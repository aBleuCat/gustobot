import {
	SlashCommandSubcommandBuilder,
	MessageFlags,
	type ChatInputCommandInteraction,
	type AutocompleteInteraction,
} from "discord.js";
import rawHorseValues from "../../data/horses.json" with { type: "json" };
import { castAsHorseData } from "../../type-utils.js";
import { config, immutConfig } from "../../lib/config.js";
import devLog from "../../lib/helpers/dev-log.js";
import {
	conditionHorse,
	horseName,
} from "../../lib/helpers/horse-funcs.js"
import { type IUserHorses, UserHorses } from "../../lib/models.js";
import { recordUserStatsAndNotify } from "../../lib/helpers/user-stats.js";
import type { Model } from "mongoose";
import { isNullOrUndefined, notNullOrUndefined, notUndefined } from "../../lib/helpers/undefineds.js";

type VirtualInventory = {
	horses:Map<string, number>,
	horseCoins:number
}
type BulkResult = {
	wins: number,
	losses: number,
	completeLosses: number,
	noChange: number,
	netValueChange: number,
	coinsSpent: number,
	dollarsGambled: number,
	dollarsWon: number,
	dollarsLost: number,
	highestWin: number,
	highestLoss: number,
	gained: Map<string, number>,
	cycleOutput: Map<string, number>,
}
type CompressedHorse = {
	slug: string,
	value: number,
	count:number
}

const HORSE_VALUES = castAsHorseData(rawHorseValues);
const HOUSE_USER_ID = "1469509600561729710";
const COMMON_HORSE = "common_horse";
const ADMIN_IDS = immutConfig.ADMINS;
const STREAK_HORSE = "gamble_streak";
const STREAK_REQUIRED = 10;
const safeLength = 1800;
const MIN_GAMBLE_COIN_COUNT = -5;
// Horse Coin gambles: pay COIN_GAMBLE_COST, get back a uniform 0..COIN_GAMBLE_MAX_PAYOUT.
// The mean payout equals the cost, so the expected value is zero.
const COIN_GAMBLE_COST = 1;
const COIN_GAMBLE_MAX_PAYOUT = 2;
const coinPlural = COIN_GAMBLE_COST === 1 ? "" : "s";

function rollCoinPayout(): number {
	return Math.floor(Math.random() * (COIN_GAMBLE_MAX_PAYOUT + 1));
}

function rollHorseChange(): number {
	const { MIN_ROLL, MAX_ROLL } = config;
	return (
		Math.floor(Math.random() * (MAX_ROLL - MIN_ROLL + 1)) +
		MIN_ROLL
	);
}

/**
 * Update the streak for a user after a gamble outcome.
 * isNetWin = true if net value change > 0.
 * Returns { newStreak, awarded } — awarded=true means user hit STREAK_REQUIRED.
 */
async function updateStreak(userId: string, isNetWin: boolean, interaction: ChatInputCommandInteraction) {
	if (!isNetWin) {
		await UserHorses.updateOne(
			{ userId },
			{ $set: { gamblingStreak: 0 } },
			{ upsert: true },
		);
		return { newStreak: 0, awarded: false };
	}

	const previousInventory = await UserHorses.findOneAndUpdate(
		{ userId },
		[
			{
				$set: {
					gamblingStreak: {
						$let: {
							vars: {
								nextStreak: {
									$add: [
										{
											$ifNull: [
												"$gamblingStreak",
												0,
											],
										},
										1,
									],
								},
							},
							in: {
								$cond: [
									{
										$gte: [
											"$$nextStreak",
											STREAK_REQUIRED,
										],
									},
									0,
									"$$nextStreak",
								],
							},
						},
					},
				},
			},
		],
		{ new: false, upsert: true },
	);
	const previousStreak =
		previousInventory?.gamblingStreak ?? 0;
	const awarded = previousStreak + 1 >= STREAK_REQUIRED;
	await recordUserStatsAndNotify(userId, {
		maxima: {
			"gambling.highestGamblingStreak": awarded
				? STREAK_REQUIRED
				: previousStreak + 1,
		},
	}, (payload) => interaction.followUp(payload));
	return {
		newStreak: awarded ? 0 : previousStreak + 1,
		awarded,
	};
}

function getClosestHorse(targetValue: number): string {
	let minDiff = Infinity;
	let candidates: string[] = [];
	for (const [slug, data] of Object.entries(HORSE_VALUES)) {
		if (data.comp === false) continue;
		if (data.getByGamble === false) continue;
		const diff = Math.abs(data.value - targetValue);
		if (diff < minDiff) {
			minDiff = diff;
			candidates = [slug];
		} else if (diff === minDiff) {
			candidates.push(slug);
		}
	}

	return notUndefined(candidates[Math.floor(Math.random() * candidates.length)]);
}

function calculateCoinCostPerHorse(coinAmount: number): number {
	return Math.max(
		1,
		Math.ceil(
			(coinAmount / 50) * config.PROGRESSIVE_COIN_GAMBLE_TAX,
		),
	);
}

//Literally legacy code the only ref is INSIDE COMMENTED CODE
function requiredHorseCoins(coinAmount: number): number {
	return (
		Math.ceil(
			(coinAmount / 50) * config.PROGRESSIVE_COIN_GAMBLE_TAX,
		) || 1
	);
}

function normalizeHorseMap(inventory: IUserHorses | null | undefined) {
	if (!inventory) return inventory;
	if (inventory.horses instanceof Map) return inventory;
	const source =
		inventory.horses && typeof inventory.horses === "object"
			? inventory.horses
			: {};
	inventory.horses = new Map(Object.entries(source));
	if (typeof inventory.markModified === "function")
		inventory.markModified("horses");
	return inventory;
}

async function getOrCreateInventory(UserHorses: Model<IUserHorses>, userId: string): Promise<IUserHorses> {
	let inv = await UserHorses.findOne({ userId });
	inv ||= new UserHorses({
		userId,
		horses: new Map(),
		horseCoins: 0,
	});
	return notNullOrUndefined(normalizeHorseMap(inv));
}

// Returns [{slug, value, count}] sorted by value — does NOT expand by count to avoid OOM
function getSortedHorseList(inventory: IUserHorses, sortDir = "asc"): CompressedHorse[] {
	const list: CompressedHorse[] = [];
	for (const [slug, count] of inventory.horses.entries()) {
		if (count > 0 && HORSE_VALUES[slug]) {
			list.push({
				slug,
				value: HORSE_VALUES[slug].value,
				count,
			});
		}
	}

	list.sort((a, b) =>
		sortDir === "asc" ? a.value - b.value : b.value - a.value,
	);
	return list;
}

/**
 * Simulate one bulk gamble pass over an array of slugs.
 * Mutates virtualInv in place. Does NOT touch the DB.
 */
function simulateBulkPass(slugsToGamble: string[],
						  virtualInv: VirtualInventory,
						  costPerHorse: number): BulkResult {
	let wins = 0;
	let losses = 0;
	let completeLosses = 0;
	let noChange = 0;
	let netValueChange = 0;
	let coinsSpent = 0;
	let dollarsGambled = 0;
	let dollarsWon = 0;
	let dollarsLost = 0;
	let highestWin = 0;
	let highestLoss = 0;
	const gained: Map<string, number> = new Map();
	const cycleOutput: Map<string, number> = new Map();

	for (const slug of slugsToGamble) {
		if ((virtualInv.horses.get(slug) || 0) <= 0) continue;

		virtualInv.horseCoins -= costPerHorse;
		coinsSpent += costPerHorse;
		const startValue = notUndefined(HORSE_VALUES[slug]).value;
		dollarsGambled += startValue;

		if (
			virtualInv.horseCoins < 0 &&
			Math.random() < config.CONFISCATE_CHANCE
		) {
			virtualInv.horses.set(
				slug,
				notUndefined(virtualInv.horses.get(slug)) - 1,
			);
			netValueChange -= startValue;
			dollarsLost -= startValue;
			highestLoss = Math.min(highestLoss, -startValue);
			completeLosses++;
			continue;
		}

		const change = rollHorseChange();
		const targetValue = startValue + change;
		const effectivelossthresh =
			config.LOSS_THRESHOLD -
			Math.max(0, (startValue - 100) / 10);

		if (change < effectivelossthresh) {
			virtualInv.horses.set(
				slug,
				notUndefined(virtualInv.horses.get(slug)) - 1,
			);
			netValueChange -= startValue;
			dollarsLost -= startValue;
			highestLoss = Math.min(highestLoss, -startValue);
			completeLosses++;
		} else {
			const closestSlug = getClosestHorse(targetValue);
			const endValue = notUndefined(HORSE_VALUES[closestSlug]).value;
			const actualDiff = endValue - startValue;

			virtualInv.horses.set(
				slug,
				notUndefined(virtualInv.horses.get(slug)) - 1,
			);

			if (closestSlug === slug) {
				virtualInv.horses.set(
					slug,
					(virtualInv.horses.get(slug) || 0) + 1,
				);
				noChange++;
				cycleOutput.set(
					slug,
					(cycleOutput.get(slug) || 0) + 1,
				);
			} else {
				virtualInv.horses.set(
					closestSlug,
					(virtualInv.horses.get(closestSlug) || 0) + 1,
				);
				gained.set(
					closestSlug,
					(gained.get(closestSlug) || 0) + 1,
				);
				cycleOutput.set(
					closestSlug,
					(cycleOutput.get(closestSlug) || 0) + 1,
				);
				netValueChange += actualDiff;
				if (actualDiff > 0) {
					wins++;
					dollarsWon += actualDiff;
					highestWin = Math.max(highestWin, actualDiff);
				} else if (actualDiff < 0) {
					losses++;
					dollarsLost += actualDiff;
					highestLoss = Math.min(
						highestLoss,
						actualDiff,
					);
				}
			}
		}
	}

	return {
		wins,
		losses,
		completeLosses,
		noChange,
		netValueChange,
		coinsSpent,
		dollarsGambled,
		dollarsWon,
		dollarsLost,
		highestWin,
		highestLoss,
		gained,
		cycleOutput,
	};
}

/**
 * Format a single per-cycle log block.
 */
function formatCycleLog(
	cycleNumber: number,
	horseLabel: string,
	result: BulkResult,
	bankedThisCycle: string[],
	coinsAfter: number,
): string {
	const {
		wins,
		losses,
		completeLosses,
		noChange,
		netValueChange,
		coinsSpent,
		gained,
	} = result;
	const totalGambled = wins + losses + completeLosses + noChange;
	const avgChange =
		totalGambled > 0
			? Math.round(netValueChange / totalGambled)
			: 0;

	let gainedLines = "";
	for (const [slug, cnt] of [...gained.entries()].sort(
		(a, b) => b[1] - a[1],
	)) {
		gainedLines += `\n+${cnt} ${horseName(slug)} ($${HORSE_VALUES[slug]?.value})`;
	}

	let bankedLines = "";
	if (bankedThisCycle.length > 0) {
		const bankedMap = new Map();
		for (const slug of bankedThisCycle)
			bankedMap.set(slug, (bankedMap.get(slug) || 0) + 1);
		for (const [slug, cnt] of bankedMap.entries()) {
			bankedLines += `\n! Banked: ${cnt} ${horseName(slug)} (-${cnt} 🪙)`;
		}
	}

	return (
		`**Cycle #${cycleNumber}**\n` +
		"```patch\n" +
		`- Gambled: ${totalGambled} ${horseLabel}\n` +
		`+ Wins:    ${wins}\n` +
		`- Losses:  ${losses}\n` +
		`- Complete Losses: ${completeLosses}\n` +
		`= No Change: ${noChange}\n` +
		`= Net:      ${netValueChange >= 0 ? "+" : ""}$${netValueChange} (${avgChange >= 0 ? "+" : ""}$${avgChange}/horse)\n` +
		`- Coins Spent: ${coinsSpent}\n` +
		`+ Coins Left:  ${coinsAfter}\n` +
		"```" +
		(gainedLines ? "\n**Gained:**" + gainedLines : "") +
		(bankedLines ? "\n" + bankedLines : "")
	);
}

const gambleCommand = {
	data: new SlashCommandSubcommandBuilder()
		.setName("gamble")
		.setDescription(
			"Gamble horses; minimum coin requirement scales with your coin balance",
		)
		.addStringOption((option) =>
			option
				.setName("horse")
				.setDescription(
					'The horse to gamble, "Horse Coin", "top", or "bottom".',
				)
				.setRequired(true)
				.setAutocomplete(true),
		)
		.addIntegerOption((option) =>
			option
				.setName("count")
				.setDescription(
					"Number of gamblings (1-100, or 0 for all). For top/bottom: 0 = gamble all.",
				)
				.setRequired(false)
				.setMinValue(0)
				.setMaxValue(100),
		)
		.addIntegerOption((option) =>
			option
				.setName("cycles")
				.setDescription(
					"Number of times to re-gamble the resulting horses (2-20).",
				)
				.setRequired(false)
				.setMinValue(2)
				.setMaxValue(20),
		)
		.addIntegerOption((option) =>
			option
				.setName("bankhorses")
				.setDescription(
					"Protect horses valued above this amount. -0.3 coins banked.",
				)
				.setRequired(false)
				.setMinValue(0),
		)
		.addBooleanOption((option) =>
			option
				.setName("test")
				.setDescription(
					"(Admin only) Simulate gambles without spending horses.",
				)
				.setRequired(false),
		)
		.addBooleanOption((option) => 
			option
				.setName("ephemeral")
				.setDescription("Should people not see this in the channel? Defaults to true")
				.setRequired(false)
		),

	async autocomplete(interaction: AutocompleteInteraction) {
		try {
			const focused = interaction.options
				.getFocused()
				.toLowerCase();
			const inventory = normalizeHorseMap(
				await UserHorses.findOne({
					userId: interaction.user.id,
				}).lean<IUserHorses>()
			)


			const choices = [
				{
					name: "📈 top — gamble most valuable horses",
					value: "top",
				},
				{
					name: "📉 bottom — gamble least valuable horses",
					value: "bottom",
				},
			];

			if ((inventory?.horseCoins || 0) >= COIN_GAMBLE_COST) {
				choices.push({
					name: "🪙 Horse Coin",
					value: "horse_coin",
				});
			}

			if (inventory?.horses) {
				for (const [
					slug,
					count,
				] of inventory.horses.entries()) {
					if (count > 0 && HORSE_VALUES[slug]) {
						choices.push({
							name: `${horseName(slug)} (x${count})`,
							value: slug,
						});
					}
				}
			}

			const filtered = choices
				.filter((c) => c.name.toLowerCase().includes(focused))
				.slice(0, 25);

			await interaction.respond(filtered);
		} catch (error) {
			console.error("horsegamble autocomplete error:", error);
			try {
				await interaction.respond([]);
			} catch {}
		}
	},

	async execute(interaction: ChatInputCommandInteraction) {
		const horseSlug = notUndefined(interaction.options
			.getString("horse")
			?.trim()
			.toLowerCase());
		const count = interaction.options.getInteger("count") ?? 1;
		const cycles =
			interaction.options.getInteger("cycles") ?? null;
		const bankAbove =
			interaction.options.getInteger("bankhorses") ?? null;
		const isTest =
			interaction.options.getBoolean("test") ?? false;
		const isEphemeral = interaction.options.getBoolean("ephemeral") ?? true;

		devLog(
			`/horsegamble: User ${interaction.user.id} initiated gamble | horse=${horseSlug} count=${count} cycles=${cycles} bankAbove=${bankAbove} test=${isTest}`,
		);
		const isHorseCoin = horseSlug === "horse_coin";
		const isTop = horseSlug === "top";
		const isBottom = horseSlug === "bottom";
		const isTopBottom = isTop || isBottom;
		const isAdmin = ADMIN_IDS.has(interaction.user.id);
		const isCycleMode = cycles !== null && cycles >= 2;

		await interaction.deferReply({ flags: isEphemeral ? [MessageFlags.Ephemeral] : [] });

		if (isTest && !isAdmin) {
			devLog(
				`/horsegamble: Test mode denied for non-admin user ${interaction.user.id}`,
			);
			return interaction.editReply({
				content: `You don't have permission to use test mode.`,
			});
		}

		if (isCycleMode && isHorseCoin) {
			devLog(
				`/horsegamble: Cycle mode rejected for horse coin gambling from user ${interaction.user.id}`,
			);
			return interaction.editReply({
				content: `Cycle mode cannot be used with Horse Coin gambling. Yet...\n-# who am i kidding this feature aint getting added`,
			});
		}

		if (
			!isHorseCoin &&
			!isTopBottom &&
			!HORSE_VALUES[horseSlug]
		) {
			devLog(
				`/horsegamble: Invalid horse slug "${horseSlug}" from user ${interaction.user.id}`,
			);
			const match = Object.keys(HORSE_VALUES).find(
				(k) =>
					HORSE_VALUES[k]?.name.toLowerCase() ===
						horseSlug || k.toLowerCase() === horseSlug,
			);

			const suggestion = match
				? ` Did you mean **${horseName(match)}**?`
				: "";
			return interaction.editReply({
				content: `**${horseSlug}** isn't a valid horse.${suggestion}`,
			});
		}

		let inventory = isTest
			? null
			: normalizeHorseMap(await UserHorses.findOne({
				userId: interaction.user.id,
			}).lean<IUserHorses>());
		devLog(
			`/horsegamble: Loaded inventory for user ${interaction.user.id} | coins=${inventory?.horseCoins || 0}`,
			"micro",
		);

		if (!isTest) {
			if (!inventory) {
				devLog(
					`/horsegamble: Creating new inventory for user ${interaction.user.id}`,
					"micro",
				);
				inventory = new UserHorses({
					userId: interaction.user.id,
					horses: new Map(),
					horseCoins: 0,
				});
			}

			normalizeHorseMap(inventory);
			if ((inventory.horseCoins || 0) < MIN_GAMBLE_COIN_COUNT) {
				devLog(
					`/horsegamble: User ${interaction.user.id} has debt of ${inventory.horseCoins}, gamble denied`,
					"micro",
				);
				return interaction.editReply({
					content: `You are in coin debt (**${inventory.horseCoins}**). You cannot gamble until you break even.`,
				});
			}
			/* Do we really need this
            if (!isHorseCoin) {
                const required = requiredHorseCoins(inventory.horseCoins || 0);
                if ((inventory.horseCoins || 0) < required) {
                    devLog(`/horsegamble: User ${interaction.user.id} insufficient coins for horse gamble | required=${required} have=${inventory.horseCoins}`, 'micro');
                    return interaction.editReply({
                        content: `You need at least **${required}** Horse Coins to gamble horses (ceil(coins/50*TAX)). You have **${inventory.horseCoins || 0}**.`,
                        flags: [MessageFlags.Ephemeral]
                    });
                }
            } */
		}

		// Horse coin gamble
		if (isHorseCoin) {
			devLog(
				`/horsegamble: Starting horse coin gamble for user ${interaction.user.id} | available=${isTest ? "test" : inventory?.horseCoins}`,
			);
			const available = isTest
				? Infinity
				: inventory?.horseCoins || 0;
			if (!isTest && available < COIN_GAMBLE_COST) {
				return interaction.editReply({
					content: `You need **${COIN_GAMBLE_COST} Horse Coin${coinPlural}** to gamble a Horse Coin!`,
				});
			}

			const gamblesCount =
				count === 0
					? isTest
						? 100
						: Math.floor(available / COIN_GAMBLE_COST)
					: count;
			if (gamblesCount <= 0) {
				return interaction.editReply({
					content: `You need at least **${COIN_GAMBLE_COST} Horse Coin${coinPlural}** to gamble.`,
				});
			}

			if (gamblesCount === 1) {
				const winAmount = rollCoinPayout();
				const coinChange = winAmount - COIN_GAMBLE_COST;
				devLog(
					`/horsegamble: Single coin gamble for user ${interaction.user.id} | win=${winAmount} change=${winAmount - COIN_GAMBLE_COST}`,
					"micro",
				);
				if (!isTest) {
					//inventory should be set by now by previous function, this should be safe
					if(isNullOrUndefined(inventory)) {
						return interaction.editReply({content: "An unexpected error occurred {1}"});
					}
					inventory.horseCoins =
						inventory.horseCoins - COIN_GAMBLE_COST + winAmount;
					await inventory.save();
					await recordUserStatsAndNotify(interaction.user.id, {
						increments: {
							"gambling.totalGambles": 1,
							"gambling.wins": Number(coinChange > 0),
							"gambling.losses": Number(coinChange < 0),
							"gambling.totalCoinsGambled":
								COIN_GAMBLE_COST,
							"gambling.totalCoinsWon": Math.max(
								0,
								coinChange,
							),
							"gambling.totalCoinsLost": Math.min(
								0,
								coinChange,
							),
						},
					}, (payload) => interaction.followUp(payload));
					devLog(
						`/horsegamble: Saved user ${interaction.user.id} coin balance: ${inventory.horseCoins}`,
						"micro",
					);
				}

				const testTag = isTest
					? " *(test — no coins spent)*"
					: "";
				return interaction.editReply({
					content:
						`**Horse Coin Gamble**\n\n` +
						"```patch\n" +
						`- ${COIN_GAMBLE_COST} 🪙 → +${winAmount} 🪙${testTag}\n` +
						"```",
				});
			}

			let coinsDelta = 0;
			let wins = 0;
			let losses = 0;
			let breakEvens = 0;
			let totalCoinsWon = 0;
			let totalCoinsLost = 0;
			let highestCoinWin = 0;
			let highestCoinLoss = 0;
			for (let i = 0; i < gamblesCount; i++) {
				const winAmount = rollCoinPayout();
				const coinChange = winAmount - COIN_GAMBLE_COST;
				coinsDelta += coinChange;
				if (coinChange > 0) {
					wins++;
					totalCoinsWon += coinChange;
					highestCoinWin = Math.max(
						highestCoinWin,
						coinChange,
					);
				} else if (coinChange < 0) {
					losses++;
					totalCoinsLost += coinChange;
					highestCoinLoss = Math.min(
						highestCoinLoss,
						coinChange,
					);
				}
				else breakEvens++;
			}

			devLog(
				`/horsegamble: Bulk coin gamble for user ${interaction.user.id} | gamblesCount=${gamblesCount} wins=${wins} losses=${losses} breakEvens=${breakEvens} delta=${coinsDelta}`,
			);
			if (!isTest) {
				//Not test, inventory set
				if(isNullOrUndefined(inventory)) {
					return interaction.editReply({content: "An unexpected error occurred {2}"});
				}
				inventory.horseCoins =
					(inventory.horseCoins || 0) + coinsDelta;
				await inventory.save();
				await recordUserStatsAndNotify(interaction.user.id, {
					increments: {
						"gambling.totalGambles": gamblesCount,
						"gambling.wins": wins,
						"gambling.losses": losses,
						"gambling.totalCoinsGambled":
							gamblesCount * COIN_GAMBLE_COST,
						"gambling.totalCoinsWon": totalCoinsWon,
						"gambling.totalCoinsLost": totalCoinsLost,
					},
				}, (payload) => interaction.followUp(payload));
				devLog(
					`/horsegamble: Saved user ${interaction.user.id} bulk coin balance: ${inventory.horseCoins}`,
				);
			}

			const testTag = isTest
				? "\n(test mode — no coins spent)"
				: "";
			return interaction.editReply({
				content:
					`**Horse Coin Gamble**\n\n` +
					"```patch\n" +
					`- Gambled: ${gamblesCount} 🪙\n` +
					`+ Wins:    ${wins}\n` +
					`- Losses:  ${losses}\n` +
					`= Even:    ${breakEvens}\n` +
					`= Net:     ${coinsDelta >= 0 ? "+" : ""}${coinsDelta} 🪙\n` +
					"```" +
					testTag,
			});
		}

		// Build initial horse list
		let initialHorsesToGamble = [];
		devLog(
			`/horsegamble: Building horse list for user ${interaction.user.id} | isTopBottom=${isTopBottom}`,
			"micro",
		);

		if (isTopBottom) {
			if (isTest) {
				return interaction.editReply({
					content: `Test mode is not supported with top/bottom (no inventory to simulate against).`,
				});
			}
			//not test, so inventory is guaranteed to not be empty
			if(isNullOrUndefined(inventory)) {
				return interaction.editReply({content: "An unexpected error occurred {3}"});
			}
			const sortDir = isTop ? "desc" : "asc";
			const sorted: CompressedHorse[] = getSortedHorseList(inventory, sortDir);
			if (sorted.length === 0) {
				return interaction.editReply({
					content: `You don't have any horses to gamble!`,
				});
			}

			// Build slug list from count-aware entries without expanding billions of entries
			let remaining = count === 0 ? Infinity : count;
			for (const { slug, count: slugCount } of sorted) {
				if (remaining <= 0) break;
				const take = Math.min(slugCount, remaining);
				for (let i = 0; i < Math.min(take, 100_000); i++)
					initialHorsesToGamble.push(slug);
				remaining -= take;
			}
		} else {

			const available = isTest
				? 999
				: inventory?.horses.get(horseSlug) || 0;
			if (!isTest && available === 0) {
				devLog(
					`/horsegamble: User ${interaction.user.id} has no ${horseSlug} to gamble`,
					"micro",
				);
				return interaction.editReply({
					content: `You don't have any **${horseName(horseSlug)}**!`,
				});
			}

			const take = Math.min(
				count === 0 ? available : Math.min(count, available),
				100_000,
			);
			initialHorsesToGamble = Array.from(
				{ length: take },
				() => horseSlug,
			);
			devLog(
				`/horsegamble: Building list for user ${interaction.user.id} | slug=${horseSlug} available=${available} taking=${take}`,
				"micro",
			);
		}

		if (initialHorsesToGamble.length === 0) {
			return interaction.editReply({
				content: `Nothing to gamble!`,
			});
		}

		// Cycle mode
		if (isCycleMode) {
			devLog(
				`/horsegamble: Starting cycle mode for user ${interaction.user.id} | cycles=${cycles} bankAbove=${bankAbove}`,
				"micro",
			);

			// VirtualInv.horses: ACTIVE (non-banked) horses only, the gamble pool.
			// bankedHorses: completely separate map, never touched by simulateBulkPass.
			// staticInventory: horses outside the cycle (top/bottom subset) that remain untouched.
			const staticInventory = new Map();
			const cycleInventory: Map<string, number> = new Map();

			if (isTest) {
				for (const slug of initialHorsesToGamble) {
					cycleInventory.set(
						slug,
						(cycleInventory.get(slug) || 0) + 1,
					);
				}
			} else {
				//Not test, we can do this safely
				if(isNullOrUndefined(inventory)) {
					return interaction.editReply({content: "An unexpected error occurred {4}"});
				}
				// Preserve non-cycled horses for final merge; use cycled subset in pool.
				for (const [
					slug,
					count,
				] of inventory.horses.entries()) {
					staticInventory.set(slug, count);
				}

				for (const slug of initialHorsesToGamble) {
					if ((staticInventory.get(slug) || 0) <= 0)
						continue;
					staticInventory.set(
						slug,
						staticInventory.get(slug) - 1,
					);
					if (staticInventory.get(slug) === 0)
						staticInventory.delete(slug);
					cycleInventory.set(
						slug,
						(cycleInventory.get(slug) || 0) + 1,
					);
				}
			}

			const virtualInv: VirtualInventory = {
				horses: cycleInventory,
				horseCoins: isTest ? 9999 : inventory?.horseCoins || 0,
			};

			const bankedHorses = new Map(); // Slug -> total count banked across all cycles
			let bankingCoinDebt = 0; // Accumulated cost in tenths of a coin (3 per horse banked)
			let totalCoinsSpentOnBanking = 0; // Whole coins actually deducted so far

			let cycleHorses = [...initialHorsesToGamble];
			const cycleLogBlocks = [];
			let haltedEarly = false;
			let haltReason = "";
			let cycleWins = 0;
			let cycleLosses = 0;
			let cycleTotalLosses = 0;
			let cycleDollarsGambled = 0;
			let cycleDollarsWon = 0;
			let cycleDollarsLost = 0;
			let cycleCoinsGambled = 0;
			let cycleHighestWin = 0;
			let cycleHighestLoss = 0;
			let cycleGambles = 0;

			for (let c = 1; c <= cycles; c++) {
				devLog(
					`/horsegamble: Cycle mode - user ${interaction.user.id} - starting cycle ${c}/${cycles} | horses=${cycleHorses.length} coins=${virtualInv.horseCoins}`,
					"micro",
				);

				// Recalculate cost per horse since coins have changed
				const currentCostPerHorse = calculateCoinCostPerHorse(
					virtualInv.horseCoins,
				);

				// Halt check before each cycle
				if (
					virtualInv.horseCoins <
					(config.MIN_CYCLE_COIN_COUNT ?? 0)
				) {
					haltedEarly = true;
					haltReason = `Halted before cycle ${c}: coins (${virtualInv.horseCoins}) fell below MIN_CYCLE_COIN_COUNT (${config.MIN_CYCLE_COIN_COUNT ?? 0}).`;
					devLog(
						`/horsegamble: Cycle halted due to low coins: ${haltReason}`,
						"micro",
					);
					break;
				}

				if (cycleHorses.length === 0) {
					haltedEarly = true;
					haltReason = `Halted before cycle ${c}: no horses left to gamble.`;
					devLog(
						`/horsegamble: Cycle halted due to no horses`,
						"micro",
					);
					break;
				}

				// Banking setup
				// Each horse banked costs 0.3 coins
				// Whole coins deducted incrementally as ceil(debt) ticks up
				const bankedThisCycle: string[] = [];
				if (bankAbove !== null) {
					const toGamble = [];
					for (const slug of cycleHorses) {
						const value = HORSE_VALUES[slug]?.value ?? 0;
						if (
							value > bankAbove &&
							(virtualInv.horses.get(slug) || 0) > 0
						) {
							// Move horse out of active pool into the separate bankedHorses map
							virtualInv.horses.set(
								slug,
								notUndefined(virtualInv.horses.get(slug)) - 1,
							);
							bankedHorses.set(
								slug,
								(bankedHorses.get(slug) || 0) + 1,
							);
							bankingCoinDebt += 3;
							bankedThisCycle.push(slug);
						} else {
							toGamble.push(slug);
						}
					}

					cycleHorses = toGamble;

					// Deduct newly-owed whole coins (ceil increments)
					const newWholeCoins =
						Math.ceil(bankingCoinDebt / 10) -
						totalCoinsSpentOnBanking;
					if (newWholeCoins > 0) {
						virtualInv.horseCoins -= newWholeCoins;
						totalCoinsSpentOnBanking += newWholeCoins;
					}
				}

				if (cycleHorses.length === 0) {
					cycleLogBlocks.push(
						`**Cycle #${c}**\nAll horses were banked — nothing to gamble.\nHorse Coins Remaining: ${virtualInv.horseCoins}`,
					);
					break;
				}

				// Gamble pass
				devLog(
					`/horsegamble: Cycle ${c} - executing gamble pass for user ${interaction.user.id} | count=${cycleHorses.length}`,
					"micro",
				);
				const result = simulateBulkPass(
					cycleHorses,
					virtualInv,
					currentCostPerHorse,
				);
				cycleWins += result.wins;
				cycleLosses += result.losses;
				cycleTotalLosses += result.completeLosses;
				cycleGambles +=
					result.wins +
					result.losses +
					result.completeLosses +
					result.noChange;
				cycleDollarsGambled += result.dollarsGambled;
				cycleDollarsWon += result.dollarsWon;
				cycleDollarsLost += result.dollarsLost;
				cycleCoinsGambled += result.coinsSpent;
				cycleHighestWin = Math.max(
					cycleHighestWin,
					result.highestWin,
				);
				cycleHighestLoss = Math.min(
					cycleHighestLoss,
					result.highestLoss,
				);
				devLog(
					`/horsegamble: Cycle ${c} results: wins=${result.wins} losses=${result.losses} completeLosses=${result.completeLosses} netChange=${result.netValueChange}`,
					"micro",
				);
				const uniqueHorseTypes = [...new Set(cycleHorses)];
				let horseLabel;
				horseLabel =
					uniqueHorseTypes.length === 1
						? `${cycleHorses.length} ${horseName(uniqueHorseTypes[0])}`
						: `${cycleHorses.length} horses`;
				cycleLogBlocks.push(
					formatCycleLog(
						c,
						horseLabel,
						result,
						bankedThisCycle,
						virtualInv.horseCoins,
					),
				);

				// Next cycle pool = only horses that came out of this cycle pass.
				// Horses not in cycle remain in staticInventory until final merge.
				const nextCycleHorses = [];
				for (const [
					slug,
					cnt,
				] of result.cycleOutput.entries()) {
					if (!HORSE_VALUES[slug] || cnt <= 0) continue;
					for (let i = 0; i < cnt; i++)
						nextCycleHorses.push(slug);
				}

				cycleHorses = nextCycleHorses;
			}

			// Diff original input vs final horses to determine net losses/gains to the house, for db updates and final summary
			const originalMap: Map<string, number> = new Map();
			for (const s of initialHorsesToGamble)
				originalMap.set(s, (originalMap.get(s) || 0) + 1);

			const finalActiveMap: Map<string, number> = new Map();
			for (const [s, cnt] of virtualInv.horses.entries()) {
				if (HORSE_VALUES[s] && cnt > 0)
					finalActiveMap.set(s, cnt);
			}

			// Final values should also include banked horses (they are protected and still owned)
			const finalFullMap = new Map(finalActiveMap);
			for (const [s, cnt] of bankedHorses.entries()) {
				finalFullMap.set(s, (finalFullMap.get(s) || 0) + cnt);
			}

			// GustoBot receives: horses present in original but missing/reduced in active final
			const lostToHouse: Map<string, number> = new Map();
			for (const [s, origCnt] of originalMap.entries()) {
				const lost = origCnt - (finalFullMap.get(s) || 0);
				if (lost > 0) lostToHouse.set(s, lost);
			}

			// GustoBot pays out: horses present in active final beyond original counts
			const gainedFromHouse = new Map();
			for (const [s, finalCnt] of finalFullMap.entries()) {
				const gained = finalCnt - (originalMap.get(s) || 0);
				if (gained > 0) gainedFromHouse.set(s, gained);
			}

			const originalValue = [...originalMap.entries()].reduce(
				(sum, [s, cnt]) =>
					sum + (HORSE_VALUES[s]?.value ?? 0) * cnt,
				0,
			);
			const finalActiveValue = [
				...finalActiveMap.entries(),
			].reduce(
				(sum, [s, cnt]) =>
					sum + (HORSE_VALUES[s]?.value ?? 0) * cnt,
				0,
			);
			const bankedValue = [...bankedHorses.entries()].reduce(
				(sum, [s, cnt]) =>
					sum + (HORSE_VALUES[s]?.value ?? 0) * cnt,
				0,
			);
			const finalValue = finalActiveValue + bankedValue;
			const totalNetChange = finalValue - originalValue;
			const totalGambledCount = initialHorsesToGamble.length;
			const totalAvgChange =
				totalGambledCount > 0
					? Math.round(totalNetChange / totalGambledCount)
					: 0;
			const totalCoinsSpent = isTest
				? 0
				: (inventory?.horseCoins || 0) - virtualInv.horseCoins;

			// Db updates
			if (!isTest) {
				//inventory safe?
				if(isNullOrUndefined(inventory)) {
					return interaction.editReply({content: "An unexpected error occurred {5}"});
				}
				devLog(
					`/horsegamble: Cycle mode finalized for user ${interaction.user.id} | totalNetChange=${totalNetChange} finalCoins=${virtualInv.horseCoins}`,
					"micro",
				);
				// Write full inventory: unaffected horses + cycled horses + banked horses.
				inventory.horses = new Map(staticInventory);
				for (const [
					slug,
					cnt,
				] of virtualInv.horses.entries()) {
					inventory.horses.set(
						slug,
						(inventory.horses.get(slug) || 0) + cnt,
					);
				}

				for (const [slug, cnt] of bankedHorses.entries()) {
					inventory.horses.set(
						slug,
						(inventory.horses.get(slug) || 0) + cnt,
					);
				}

				inventory.horseCoins = virtualInv.horseCoins;
				inventory.lastGamble = Date.now();
				devLog(
					`/horsegamble: Saving cycle mode inventory for user ${interaction.user.id}`,
					"micro",
				);

				const houseInv = await getOrCreateInventory(
					UserHorses,
					HOUSE_USER_ID,
				);
				for (const [slug, cnt] of lostToHouse.entries()) {
					houseInv.horses.set(
						slug,
						(houseInv.horses.get(slug) || 0) + cnt,
					);
				}

				for (const [slug, cnt] of gainedFromHouse.entries()) {
					houseInv.horses.set(
						slug,
						Math.max(
							0,
							(houseInv.horses.get(slug) || 0) - cnt,
						),
					);
				}

				await houseInv.save();
				await inventory.save();
				devLog(
					`/horsegamble: Cycle mode inventory saved and conditioned for user ${interaction.user.id}`,
					"micro",
				);
			}

			// Streak tracking: cycle counts as one outcome based on total net change
			let cycleStreakMessage = "";
			if (!isTest) {
				//Not test
				if(isNullOrUndefined(inventory)) {
					return interaction.editReply({content: "An unexpected error occurred {6}"});
				}
				const {
					newStreak: cycleStreak,
					awarded: cycleAwarded,
				} = await updateStreak(
					interaction.user.id,
					totalNetChange > 0,
					interaction,
				);
				await recordUserStatsAndNotify(interaction.user.id, {
					increments: {
						"gambling.totalGambles": cycleGambles,
						"gambling.wins": cycleWins,
						"gambling.losses":
							cycleLosses + cycleTotalLosses,
						"gambling.totalDollarsGambled":
							cycleDollarsGambled,
						"gambling.totalDollarsWon": cycleDollarsWon,
						"gambling.totalDollarsLost": cycleDollarsLost,
						"gambling.totalCoinsGambled":
							cycleCoinsGambled,
					},
					maxima: {
						"gambling.highestWin": cycleHighestWin,
					},
					minima: {
						"gambling.highestLoss": cycleHighestLoss,
					},
				}, (payload) => interaction.followUp(payload));
				if (cycleAwarded) {
					inventory.horses.set(
						STREAK_HORSE,
						(inventory.horses.get(STREAK_HORSE) || 0) + 1,
					);
					await inventory.save();
					cycleStreakMessage = `🏆 **GAMBLING STREAK!** You won ${STREAK_REQUIRED} in a row and received a **${horseName(STREAK_HORSE)}**!`;
					devLog(
						`/horsegamble: Streak horse awarded to user ${interaction.user.id}`,
					);
				} else if (totalNetChange > 0) {
					cycleStreakMessage = `*(Win streak: ${cycleStreak}/${STREAK_REQUIRED})*`;
				}
			}

			// Final summary
			const initialHorseLabel = isTop
				? "top horses"
				: isBottom
					? "bottom horses"
					: horseName(horseSlug);
			const finalLines = [
				`🎲 **Final Gambling Results after ${cycleLogBlocks.length} Cycle${cycleLogBlocks.length === 1 ? "" : "s"}**`,
				`Gambled ${totalGambledCount} horses (started as ${initialHorsesToGamble.length} ${initialHorseLabel})`,
				`Starting Value: $${originalValue}`,
				`Final Active Value: $${finalActiveValue}`,
				`Banked Value: $${bankedValue}`,
				`Total Value (active + banked): $${finalValue}`,
				`Net Change (active + banked): $${totalNetChange >= 0 ? "+" : ""}${totalNetChange} ($${totalAvgChange >= 0 ? "+" : ""}${totalAvgChange} avg. per horse)`,
				`Final Horses:`,
			];

			// Active horses sorted by value desc
			const finalGrouped = new Map(
				[...finalActiveMap.entries()].sort(
					(a, b) =>
						(HORSE_VALUES[b[0]]?.value ?? 0) -
						(HORSE_VALUES[a[0]]?.value ?? 0),
				),
			);
			for (const [s, cnt] of finalGrouped.entries()) {
				finalLines.push(
					`${cnt} ${horseName(s)} ($${HORSE_VALUES[s]?.value})`,
				);
			}

			if (finalGrouped.size === 0) finalLines.push(`*(none)*`);

			// Banked horses sorted by value desc
			if (bankedHorses.size > 0) {
				const bankedSorted = [...bankedHorses.entries()].sort(
					(a, b) =>
						(HORSE_VALUES[b[0]]?.value ?? 0) -
						(HORSE_VALUES[a[0]]?.value ?? 0),
				);
				for (const [s, cnt] of bankedSorted) {
					finalLines.push(
						`Horses Banked: ${cnt} ${horseName(s)} (-${totalCoinsSpentOnBanking} Horse Coin${totalCoinsSpentOnBanking === 1 ? "" : "s"})`,
					);
				}
			}

			finalLines.push(
				`Horse Coins Spent: ${isTest ? "(test)" : totalCoinsSpent}`,
				`Horse Coins Remaining: ${isTest ? "(test)" : virtualInv.horseCoins}`,
			);
			if (haltedEarly) finalLines.push(`⚠️ ${haltReason}`);
			if (isTest)
				finalLines.push(
					`*(test mode — no horses or coins spent)*`,
				);
			if (cycleStreakMessage)
				finalLines.push(cycleStreakMessage);

			// Attach cycle logs + final summary in one file
			const fileContent = [
				`// gamblelog.js generated at ${new Date().toISOString()}`,
				"",
				...cycleLogBlocks,
				"",
				"=== FINAL SUMMARY ===",
				finalLines.join("\n"),
			].join("\n\n");

			// In case of humongous outputs (cough cough nathan)
			const finalText = finalLines.join("\n");
			const trueFinalLines =
				finalText.length > safeLength
					? [
							...finalLines.slice(0, 10),
							"... (full in attached file)",
						].concat(finalLines.slice(-10))
					: finalLines;
			await interaction.editReply({
				content: trueFinalLines.join("\n"),
				files: [
					{
						attachment: Buffer.from(fileContent, "utf8"),
						name: "gamblelog.js",
					},
				],
			});
			if (!isTest)
				conditionHorse(notNullOrUndefined(inventory), { interaction }).catch(
					(error) =>
						console.error("conditionHorse error:", error),
				);
			return;
		}

		// Original single gamble logic (cycle=1, count=1)
		if (initialHorsesToGamble.length === 1) {
			const slug = notUndefined(initialHorsesToGamble[0]);
			const costPerHorse = calculateCoinCostPerHorse(
				isTest ? 100 : inventory?.horseCoins || 0,
			);
			devLog(
				`/horsegamble: Single gamble for user ${interaction.user.id} | horse=${slug} costPerHorse=${costPerHorse}`,
			);

			if (!isTest) {
				//Not test
				if(isNullOrUndefined(inventory)) {
					return interaction.editReply({content: "An unexpected error occurred {7}"});
				}
				inventory.horseCoins -= costPerHorse;
				if (
					inventory.horseCoins < 0 &&
					Math.random() < config.CONFISCATE_CHANCE
				) {
					devLog(
						`/horsegamble: Confiscation triggered for user ${interaction.user.id} | horse=${slug} debt=${inventory.horseCoins}`,
					);
					inventory.horses.set(
						slug,
						notUndefined(inventory.horses.get(slug)) - 1,
					);
					const houseInv = await getOrCreateInventory(
						UserHorses,
						HOUSE_USER_ID,
					);
					houseInv.horses.set(
						slug,
						(houseInv.horses.get(slug) || 0) + 1,
					);
					await houseInv.save();
					await updateStreak(interaction.user.id, false, interaction);
					await recordUserStatsAndNotify(interaction.user.id, {
						increments: {
							"gambling.totalGambles": 1,
							"gambling.losses": 1,
							"gambling.totalDollarsGambled":
								notUndefined(HORSE_VALUES[slug]).value,
							"gambling.totalDollarsLost":
								-notUndefined(HORSE_VALUES[slug]).value,
							"gambling.totalCoinsGambled":
								costPerHorse,
						},
						minima: {
							"gambling.highestLoss":
								-notUndefined(HORSE_VALUES[slug]).value,
						},
					}, (payload) => interaction.followUp(payload));
					return interaction.editReply(
						`🚔 You gambled into debt and the **police confiscated your ${horseName(slug)}**!`,
					);
				}
			}

			const now = Date.now();
			const lastGamble = isTest ? 0 : inventory?.lastGamble || 0;
			let frenzyMessage = "";
			let frenzyGambles = 0;

			if (
				!isTest &&
				now - lastGamble < config.FRENZY_THRESHOLD_MS &&
				Math.random() < config.FRENZY_CHANCE
			) {
				if(isNullOrUndefined(inventory)) {
					return interaction.editReply({content: "An unexpected error occurred {8}"});
				}
				const victims: {slug: string, value: number}[] = [];
				for (const entry of getSortedHorseList(
					inventory,
					"asc",
				)) {
					const availableCount =
						entry.slug === slug
							? entry.count - 1
							: entry.count;
					for (
						let i = 0;
						i < availableCount && victims.length < 2;
						i++
					) {
						victims.push({
							slug: entry.slug,
							value: entry.value,
						});
					}

					if (victims.length >= 2) break;
				}

				if (victims.length > 0) {
					frenzyGambles = victims.length;
					frenzyMessage = `\n\n🔥 **GAMBLING FRENZY!** You got too excited! You accidentally put ${victims.length} more horses into the pit:`;
					for (const victim of victims) {
						inventory.horses.set(
							victim.slug,
							notUndefined(inventory.horses.get(victim.slug)) - 1,
						);
						const fChange = rollHorseChange();
						const fTarget = victim.value + fChange;
						const effectivelossthresh =
							config.LOSS_THRESHOLD -
							Math.max(0, (victim.value - 100) / 10);
						if (fChange < effectivelossthresh) {
							const frenzyHouseInv =
								await getOrCreateInventory(
									UserHorses,
									HOUSE_USER_ID,
								);
							frenzyHouseInv.horses.set(
								victim.slug,
								(frenzyHouseInv.horses.get(
									victim.slug,
								) || 0) + 1,
							);
							await frenzyHouseInv.save();
							frenzyMessage += `\n* Your **${horseName(victim.slug)}** ran away in the confusion!`;
						} else {
							const fClosest = getClosestHorse(fTarget);
							inventory.horses.set(
								fClosest,
								(inventory.horses.get(fClosest) ||
									0) + 1,
							);
							frenzyMessage += `\n* Your **${horseName(victim.slug)}** was traded for a **${horseName(fClosest)}**.`;
						}
					}
				}
			}

			const startValue = notUndefined(HORSE_VALUES[slug]).value;
			const change = rollHorseChange();
			const targetValue = startValue + change;
			const effectivelossthresh =
				config.LOSS_THRESHOLD -
				Math.max(0, (startValue - 100) / 10);

			if (change < effectivelossthresh) {
				devLog(
					`/horsegamble: Single gamble loss for user ${interaction.user.id} | horse=${slug} startValue=${startValue} change=${change}`,
					"micro",
				);
				if (!isTest) {
					if(isNullOrUndefined(inventory)) {
						return interaction.editReply({content: "An unexpected error occurred {9}"});
					}
					inventory.horses.set(
						slug,
						notUndefined(inventory.horses.get(slug)) - 1,
					);
					const houseInv = await getOrCreateInventory(
						UserHorses,
						HOUSE_USER_ID,
					);
					houseInv.horses.set(
						slug,
						(houseInv.horses.get(slug) || 0) + 1,
					);
					await houseInv.save();
					await inventory.save();
					await recordUserStatsAndNotify(interaction.user.id, {
						increments: {
							"gambling.totalGambles": 1 + frenzyGambles,
							"gambling.losses": 1,
							"gambling.totalDollarsGambled":
								startValue,
							"gambling.totalDollarsLost": -startValue,
							"gambling.totalCoinsGambled":
								costPerHorse,
						},
						minima: {
							"gambling.highestLoss": -startValue,
						},
					}, (payload) => interaction.followUp(payload));
				}

				const testTag = isTest ? " *(test)*" : "";
				if (!isTest) {
					await updateStreak(interaction.user.id, false, interaction);
				}
				if (!isTest)
					conditionHorse(notNullOrUndefined(inventory), { interaction }).catch(
						(error) =>
							console.error(
								"conditionHorse error:",
								error,
							),
					);
				return interaction.editReply(
					`I told you gambling is bad! You lost your **${horseName(slug)}**!${frenzyMessage}${testTag}`,
				);
			}

			const closestSlug = getClosestHorse(targetValue);
			const endValue = notUndefined(HORSE_VALUES[closestSlug]).value;
			const actualDiff = endValue - startValue;
			devLog(
				`/horsegamble: Single gamble win for user ${interaction.user.id} | from=${slug}(${startValue}) to=${closestSlug}(${endValue}) diff=${actualDiff}`,
				"micro",
			);

			if (!isTest) {
				if(isNullOrUndefined(inventory)) {
					return interaction.editReply({content: "An unexpected error occurred {10}"});
				}
				inventory.horses.set(
					slug,
					notUndefined(inventory.horses.get(slug)) - 1,
				);
				inventory.horses.set(
					closestSlug,
					(inventory.horses.get(closestSlug) || 0) + 1,
				);

				const commonTransfer = Math.round(
					Math.abs(actualDiff) / 25,
				);
				if (commonTransfer > 0) {
					const houseInv = await getOrCreateInventory(
						UserHorses,
						HOUSE_USER_ID,
					);
					if (actualDiff < 0) {
						houseInv.horses.set(
							COMMON_HORSE,
							(houseInv.horses.get(COMMON_HORSE) || 0) +
								commonTransfer,
						);
						devLog(
							`/horsegamble: House gained ${commonTransfer} common horses from user ${interaction.user.id}`,
							"micro",
						);
					} else if (actualDiff > 0) {
						const houseCurrentCommon =
							houseInv.horses.get(COMMON_HORSE) || 0;
						houseInv.horses.set(
							COMMON_HORSE,
							Math.max(
								0,
								houseCurrentCommon - commonTransfer,
							),
						);
						devLog(
							`/horsegamble: House lost ${commonTransfer} common horses to user ${interaction.user.id}`,
							"micro",
						);
					}

					await houseInv.save();
				}

				inventory.lastGamble = Date.now();
				await inventory.save();
				await recordUserStatsAndNotify(interaction.user.id, {
					increments: {
						"gambling.totalGambles": 1 + frenzyGambles,
						"gambling.wins": Number(actualDiff > 0),
						"gambling.losses": Number(actualDiff < 0),
						"gambling.totalDollarsGambled": startValue,
						"gambling.totalDollarsWon": Math.max(
							0,
							actualDiff,
						),
						"gambling.totalDollarsLost": Math.min(
							0,
							actualDiff,
						),
						"gambling.totalCoinsGambled": costPerHorse,
					},
					maxima: {
						"gambling.highestWin": Math.max(
							0,
							actualDiff,
						),
					},
					minima: {
						"gambling.highestLoss": Math.min(
							0,
							actualDiff,
						),
					},
				}, (payload) => interaction.followUp(payload));
			}

			let outcomeMessage = "";
			if (closestSlug === slug) {
				outcomeMessage = `The gamble resulted in no change ($0). You kept your **${horseName(slug)}**.`;
			} else {
				const resultText =
					actualDiff >= 0
						? `won +${actualDiff}`
						: `lost ${Math.abs(actualDiff)}`;
				outcomeMessage = `You gambled your **${horseName(slug)}** (${startValue}) and ${resultText}. You got a **${horseName(closestSlug)}** (${endValue})!`;
			}

			if (isTest) outcomeMessage += " *(test)*";

			// Streak: a net value gain counts as a win
			let singleStreakMessage = "";
			if (!isTest) {
				if(isNullOrUndefined(inventory)) {
					return interaction.editReply({content: "An unexpected error occurred {11}"});
				}
				const isNetWin = actualDiff > 0;
				const { newStreak, awarded } = await updateStreak(
					interaction.user.id,
					isNetWin,
					interaction,
				);
				if (awarded) {
					inventory.horses.set(
						STREAK_HORSE,
						(inventory.horses.get(STREAK_HORSE) || 0) + 1,
					);
					await inventory.save();
					singleStreakMessage = `\n\n🏆 **GAMBLING STREAK!** You won ${STREAK_REQUIRED} in a row and received a **${horseName(STREAK_HORSE)}**!`;
					devLog(
						`/horsegamble: Streak horse awarded to user ${interaction.user.id}`,
					);
				} else if (isNetWin) {
					singleStreakMessage = `\n*(Win streak: ${newStreak}/${STREAK_REQUIRED})*`;
				}
			}

			if (!isTest)
				conditionHorse(notNullOrUndefined(inventory), { interaction }).catch(
					(error) =>
						console.error("conditionHorse error:", error),
				);
			return interaction.editReply(
				outcomeMessage + frenzyMessage + singleStreakMessage,
			);
		}

		// Bulk gamble logic (cycle=1, count>1)
		devLog(
			`/horsegamble: Starting bulk gamble for user ${interaction.user.id} | count=${initialHorsesToGamble.length}`,
			"micro",
		);
		let totalWins = 0;
		let totalLosses = 0;
		let totalCompleteLosses = 0;
		let totalNoChange = 0;
		let coinsSpent = 0;
		let netValueChange = 0;
		let totalDollarsGambled = 0;
		let totalDollarsWon = 0;
		let totalDollarsLost = 0;
		let highestWin = 0;
		let highestLoss = 0;
		const gained = new Map();
		const costPerHorse = calculateCoinCostPerHorse(
			isTest ? 100 : inventory?.horseCoins || 0,
		);

		const now = Date.now();
		const preGambleCounts = isTest
			? null
			: new Map(inventory?.horses);
		const houseInv = isTest
			? null
			: await getOrCreateInventory(UserHorses, HOUSE_USER_ID);

		for (const slug of initialHorsesToGamble) {
			if (!isTest && (inventory?.horses.get(slug) || 0) <= 0)
				continue;

			if (isTest) {
				coinsSpent += costPerHorse;
			} else {
				if(isNullOrUndefined(inventory)) {
					return interaction.editReply({content: "An unexpected error occurred {12}"});
				}
				inventory.horseCoins -= costPerHorse;
				coinsSpent += costPerHorse;
			}
			const startValue = notUndefined(HORSE_VALUES[slug]).value;
			totalDollarsGambled += startValue;
			if (!isTest) {
				if(isNullOrUndefined(inventory) || isNullOrUndefined(houseInv)) {
					return interaction.editReply({content: "An unexpected error occurred {13}"});
				}
				if (
					inventory.horseCoins < 0 &&
					Math.random() < config.CONFISCATE_CHANCE
				) {
					inventory.horses.set(
						slug,
						notUndefined(inventory.horses.get(slug)) - 1,
					);
					houseInv.horses.set(
						slug,
						(houseInv.horses.get(slug) || 0) + 1,
					);
					netValueChange -= startValue;
					totalDollarsLost -= startValue;
					highestLoss = Math.min(highestLoss, -startValue);
					totalCompleteLosses++;
					continue;
				}
			}

			const change = rollHorseChange();
			const targetValue = startValue + change;
			const effectivelossthresh =
				config.LOSS_THRESHOLD -
				Math.max(0, (startValue - 100) / 10);

			if (change < effectivelossthresh) {
				if (!isTest) {
					if(isNullOrUndefined(inventory) || isNullOrUndefined(houseInv)) {
						return interaction.editReply({content: "An unexpected error occurred {14}"});
					}
					inventory.horses.set(
						slug,
						notUndefined(inventory.horses.get(slug)) - 1,
					);
					houseInv.horses.set(
						slug,
						(houseInv.horses.get(slug) || 0) + 1,
					);
				}

				netValueChange -= startValue;
				totalDollarsLost -= startValue;
				highestLoss = Math.min(highestLoss, -startValue);
				totalCompleteLosses++;
			} else {
				const closestSlug = getClosestHorse(targetValue);
				const endValue = notUndefined(HORSE_VALUES[closestSlug]).value;
				const actualDiff = endValue - startValue;

				if (!isTest) {
					if(isNullOrUndefined(inventory)) {
						return interaction.editReply({content: "An unexpected error occurred {15}"});
					}
					inventory.horses.set(
						slug,
						notUndefined(inventory.horses.get(slug)) - 1,
					);
				}

				if (closestSlug === slug) {
					if (!isTest) {
						if(isNullOrUndefined(inventory)) {
							return interaction.editReply({content: "An unexpected error occurred {16}"});
						}
						inventory.horses.set(
							slug,
							(inventory.horses.get(slug) || 0) + 1,
						);
					}

					totalNoChange++;
				} else {
					if (!isTest) {
						if(isNullOrUndefined(inventory) || isNullOrUndefined(houseInv)) {
							return interaction.editReply({content: "An unexpected error occurred {17}"});
						}
						inventory.horses.set(
							closestSlug,
							(inventory.horses.get(closestSlug) || 0) +
								1,
						);
						const commonTransfer = Math.round(
							Math.abs(actualDiff) / 25,
						);
						if (commonTransfer > 0) {
							if (actualDiff < 0) {
								houseInv.horses.set(
									COMMON_HORSE,
									(houseInv.horses.get(
										COMMON_HORSE,
									) || 0) + commonTransfer,
								);
							} else if (actualDiff > 0) {
								const houseCurrentCommon =
									houseInv.horses.get(
										COMMON_HORSE,
									) || 0;
								houseInv.horses.set(
									COMMON_HORSE,
									Math.max(
										0,
										houseCurrentCommon -
											commonTransfer,
									),
								);
							}
						}
					}

					gained.set(
						closestSlug,
						(gained.get(closestSlug) || 0) + 1,
					);
					netValueChange += actualDiff;
					if (actualDiff > 0) {
						totalWins++;
						totalDollarsWon += actualDiff;
						highestWin = Math.max(
							highestWin,
							actualDiff,
						);
					} else if (actualDiff < 0) {
						totalLosses++;
						totalDollarsLost += actualDiff;
						highestLoss = Math.min(
							highestLoss,
							actualDiff,
						);
					}
				}
			}
		}

		let bulkStreakMessage = "";
		if (!isTest) {
			if(isNullOrUndefined(inventory) || isNullOrUndefined(houseInv)) {
				return interaction.editReply({content: "An unexpected error occurred {18}"});
			}
			devLog(
				`/horsegamble: Bulk gamble completed for user ${interaction.user.id} | wins=${totalWins} losses=${totalLosses} completeLosses=${totalCompleteLosses} netChange=${netValueChange}`,
				"micro",
			);
			inventory.lastGamble = now;
			// Streak: bulk counts as one outcome based on net value
			const { newStreak, awarded } = await updateStreak(
				interaction.user.id,
				netValueChange > 0,
				interaction,
			);
			await recordUserStatsAndNotify(interaction.user.id, {
				increments: {
					"gambling.totalGambles":
						totalWins +
						totalLosses +
						totalCompleteLosses +
						totalNoChange,
					"gambling.wins": totalWins,
					"gambling.losses":
						totalLosses + totalCompleteLosses,
					"gambling.totalDollarsGambled":
						totalDollarsGambled,
					"gambling.totalDollarsWon": totalDollarsWon,
					"gambling.totalDollarsLost": totalDollarsLost,
					"gambling.totalCoinsGambled": coinsSpent,
				},
				maxima: { "gambling.highestWin": highestWin },
				minima: { "gambling.highestLoss": highestLoss },
			}, (payload) => interaction.followUp(payload));
			if (awarded) {
				inventory.horses.set(
					STREAK_HORSE,
					(inventory.horses.get(STREAK_HORSE) || 0) + 1,
				);
				bulkStreakMessage = `\n🏆 **GAMBLING STREAK!** You won ${STREAK_REQUIRED} in a row and received a **${horseName(STREAK_HORSE)}**!`;
				devLog(
					`/horsegamble: Streak horse awarded to user ${interaction.user.id}`,
				);
			} else if (netValueChange > 0) {
				bulkStreakMessage = `\n*(Win streak: ${newStreak}/${STREAK_REQUIRED})*`;
			}

			await houseInv.save();
			await inventory.save();
			devLog(
				`/horsegamble: Bulk gamble inventory saved for user ${interaction.user.id}`,
				"micro",
			);
		}

		const totalGambled =
			totalWins +
			totalLosses +
			totalCompleteLosses +
			totalNoChange;
		const avgChange =
			totalGambled > 0
				? Math.round(netValueChange / totalGambled)
				: 0;
		const coinsRemaining = isTest
			? "(test)"
			: inventory?.horseCoins || 0;

		const gainedLines = "";

		// Compute all horse changes (gained and lost)
		const horseChangeMap = new Map();
		// Count initial horses
		const initialHorseCounts = new Map();
		for (const slug of initialHorsesToGamble) {
			initialHorseCounts.set(
				slug,
				(initialHorseCounts.get(slug) || 0) + 1,
			);
		}

		// Count final horses
		const finalHorseCounts = new Map();
		if (isTest) {
			// In test mode, we can't know the real inventory, so just show gained
			for (const [slug, gainedCount] of gained.entries()) {
				finalHorseCounts.set(
					slug,
					(finalHorseCounts.get(slug) || 0) + gainedCount,
				);
			}
		} else {
			for (const [slug, cnt] of notNullOrUndefined(inventory).horses.entries()) {
				if (cnt > 0) finalHorseCounts.set(slug, cnt);
			}
		}

		// Compute net change for each horse
		const beforeCounts = preGambleCounts ?? initialHorseCounts;
		const allHorseSlugs = new Set([
			...beforeCounts.keys(),
			...finalHorseCounts.keys(),
		]);
		for (const slug of allHorseSlugs) {
			const before = beforeCounts.get(slug) || 0;
			const after = finalHorseCounts.get(slug) || 0;
			const diff = after - before;
			if (diff !== 0) horseChangeMap.set(slug, diff);
		}

		let changeLines = "";
		for (const [slug, diff] of [...horseChangeMap.entries()].sort(
			(a, b) => {
				// Sort by absolute value of change, then by value desc
				const av = Math.abs(b[1]) - Math.abs(a[1]);
				if (av !== 0) return av;
				return (
					(HORSE_VALUES[b[0]]?.value ?? 0) -
					(HORSE_VALUES[a[0]]?.value ?? 0)
				);
			},
		)) {
			const value = HORSE_VALUES[slug]?.value || 0;
			const before = beforeCounts.get(slug) || 0;
			const after = finalHorseCounts.get(slug) || 0;
			let prefix = "";
			if (diff > 0) {
				prefix = before === 0 ? "!" : "+";
			} else if (diff < 0) {
				prefix = "-";
			}

			const total = value * diff;
			const totalSign = total > 0 ? "+" : "";
			changeLines += `\n${prefix}${Math.abs(diff)} ${horseName(slug)} ($${value} * ${prefix}${Math.abs(diff)} = ${totalSign}$${total}) (${before} -> ${after})`;
		}

		const remainingLine =
			!isTopBottom && !isTest
				? `, remaining: ${inventory?.horses.get(notUndefined(initialHorsesToGamble[0])) || 0}`
				: "";

		const horseLabel = isTop
			? "top horses"
			: isBottom
				? "bottom horses"
				: horseName(initialHorsesToGamble[0]);
		const testTag = isTest
			? "\n*(test mode — no horses or coins spent)*"
			: "";

		const summary = [
			`**Horse Gamble Results**`,
			"```patch",
			`- Gambled: ${totalGambled} ${horseLabel}`,
			`+ Wins:    ${totalWins}`,
			`- Losses:  ${totalLosses}`,
			`- Complete Losses: ${totalCompleteLosses}`,
			`= No Change: ${totalNoChange}${remainingLine}`,
			`${netValueChange >= 0 ? "+" : "-"} Net Value: ${netValueChange >= 0 ? "+" : ""}$${netValueChange} (${avgChange >= 0 ? "+" : ""}$${avgChange}/horse)`,
			`- Coins Spent: ${coinsSpent}`,
			`+ Coins Left:  ${coinsRemaining}`,
			changeLines.trim() ? changeLines : "",
			"```",
			testTag || "",
		]
			.filter(Boolean)
			.join("\n");

		if (summary.length > safeLength) {
			await interaction.editReply({
				content:
					`Output too large, see attached file.` +
					bulkStreakMessage,
				files: [
					{
						attachment: Buffer.from(summary, "utf8"),
						name: "gamble.txt",
					},
				],
			});
		} else {
			await interaction.editReply({
				content: summary + bulkStreakMessage,
			});
		}

		if (!isTest)
			conditionHorse(notNullOrUndefined(inventory), { interaction }).catch(
				(error) =>
					console.error("conditionHorse error:", error),
			);
	},
};

export const data = gambleCommand.data;
export const autocomplete = gambleCommand.autocomplete;
export const execute = gambleCommand.execute;
