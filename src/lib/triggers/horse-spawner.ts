import type {
	Guild,
	GuildTextBasedChannel,
	Message,
} from "discord.js";
import {
	HorseConfig,
	UserHorses,
	UserItems,
	MessageCache,
	type IUserHorses,
	Settings,
	type HorsesSpawnPingSetting,
	UserEffects,
	GlobalEffects,
	ServerEffects,
	type IEffect,
} from "../models.js";
import stringSimilarity from "../helpers/similarity-helper.js";
import { config } from "../config.js";
import { conditionHorse } from "../helpers/horse-funcs.js";
import rawHorseValues from "../../data/horses.json" with { type: "json" };
import {
	castAsHorseData,
	returnAsTextBased,
} from "../../type-utils.js";
import devLog from "../helpers/dev-log.js";
import { createHorseCatch } from "../helpers/horse-catch-helper.js";
import queueMessage from "../helpers/message-queue.js";
import type { HorseData } from "../../types.js";
import {
	commonPresent,
	getItemEmojiText,
	legendaryPresent,
	rarePresent,
} from "../../data/items.js";
import { randInt, randItem } from "../helpers/random-helpers.js";
import { recordUserStatsAndNotify } from "../helpers/user-stats.js";

const HORSE_VALUES = castAsHorseData(rawHorseValues);

type SpawnPresentItem = typeof commonPresent;

function rollSpawnPresent(): SpawnPresentItem | undefined {
	const roll = randInt(1, 100);
	return roll === 1
		? legendaryPresent
		: roll <= 6
			? rarePresent
			: roll <= 26
				? commonPresent
				: undefined;
}

async function awardSpawnPresent(
	userId: string,
): Promise<{ name: string; emoji: string } | undefined> {
	const present = rollSpawnPresent();
	if (!present) return undefined;

	await UserItems.findOneAndUpdate(
		{ userId },
		{
			$inc: {
				[`basicItems.${present.config.slug}`]: 1,
			},
		},
		{ upsert: true, setDefaultsOnInsert: true },
	);

	let emoji = "";
	try {
		emoji = await getItemEmojiText(present.config.slug);
	} catch (error: unknown) {
		console.error(
			"Failed to resolve the spawned present emoji:",
			error,
		);
	}

	return { name: present.config.name, emoji };
}

async function awardPresentForSpawn(
	userId: string,
	wasHorseSpawned: boolean,
): Promise<{ name: string; emoji: string } | undefined> {
	return wasHorseSpawned ? awardSpawnPresent(userId) : undefined;
}

function rollHorseCoinReward(): number {
	const minDrop = config.COIN_DROP_MIN ?? config.COIN_DROP_SIZE;
	const maxDrop = config.COIN_DROP_MAX ?? config.COIN_DROP_SIZE;
	return (
		Math.floor(Math.random() * (maxDrop - minDrop + 1)) + minDrop
	);
}

async function applyAutoRelease(
	userId: string,
	channel: GuildTextBasedChannel,
	spawnedCounts: Record<string, number>,
	spawnedHorses: HorseData,
	isAutoRelease: boolean,
): Promise<{
	spawnedCounts: Record<string, number>;
	spawnedHorses: HorseData;
}> {
	if (!isAutoRelease) return { spawnedCounts, spawnedHorses };

	const releasedHorses = new Set<string>();
	for (const slug of Object.keys(spawnedCounts)) {
		const horse = spawnedHorses[slug];
		if (!horse || Math.random() >= 0.5) continue;

		try {
			// Catch creation stays sequential because catch IDs are allocated per channel.
			// eslint-disable-next-line no-await-in-loop
			await createHorseCatch(
				channel,
				{ hasJustSpawned: true, releaser: userId },
				{
					horse: [slug, horse],
					coins: rollHorseCoinReward(),
				},
			);
		} catch (error: unknown) {
			console.error(
				`Failed to auto-release ${horse.name}; keeping it for the original recipient`,
				error,
			);
			continue;
		}

		releasedHorses.add(slug);
	}

	return {
		spawnedCounts: Object.fromEntries(
			Object.entries(spawnedCounts).filter(
				([slug]) => !releasedHorses.has(slug),
			),
		),
		spawnedHorses: Object.fromEntries(
			Object.entries(spawnedHorses).filter(
				([slug]) => !releasedHorses.has(slug),
			),
		),
	};
}

const rareFlavorText = [
	"You should feed it to me! Use `/horses give` to give it to me and you won't get it back!",
	"This one is feelin' gambleable. Use `/horsegamble` to gamble. It is obligatory to do so.",
];
const flavorTextChance = 0.01;

const spawnEffectTypeRegex = /^(?<operation>[*+=])(?<target>\w+)$/iv;

function applySpawnEffects(
	effects: IEffect[],
	chance: number,
	slug: string,
) {
	let chanceSet: undefined | number;
	let chanceAdd = 0;
	let chanceMultiply = 1;
	for (const { type, value } of effects) {
		if (typeof value === "string") continue;
		const groups = spawnEffectTypeRegex.exec(type)?.groups;
		if (!groups) continue;
		const { operation, target } = groups;
		if (
			!operation ||
			!target ||
			(target !== slug && target !== "all")
		) {
			continue;
		}

		// eslint-disable-next-line unicorn/prefer-switch
		if (operation === "+") chanceAdd += value;
		else if (operation === "*") chanceMultiply *= value;
		else if (operation === "=") chanceSet = value;
	}

	const adjustedChance = chance * chanceMultiply;
	const finalChance = adjustedChance + chanceAdd;
	return chanceSet ?? finalChance;
}

// Rolls all horses with given spawn parameters.
function rollHorseSpawns(
	spawnCoefficient: number,
	antiinflator: number,
	effects: IEffect[] = [],
): {
	spawnedCounts: Record<string, number>;
	spawnedHorses: HorseData;
	anySpawned: boolean;
} {
	const spawnedHorses: HorseData = {};
	const spawnedCounts: Record<string, number> = {};
	let isAnySpawned = false;

	for (const [slug, data] of Object.entries(HORSE_VALUES)) {
		if (data.spawn === false) continue;

		const baseChance = Math.max(
			1,
			Math.floor(data.rarity * spawnCoefficient * antiinflator),
		);
		const chance = applySpawnEffects(effects, baseChance, slug);

		if (chance <= 0 || Math.floor(Math.random() * chance) !== 0) {
			continue;
		}

		spawnedCounts[slug] = (spawnedCounts[slug] ?? 0) + 1;
		isAnySpawned = true;
		spawnedHorses[slug] = data;
	}

	return { spawnedCounts, spawnedHorses, anySpawned: isAnySpawned };
}

// Guaranteed single-horse spawn by slug.
function forceSingleHorse(slug: string): {
	spawnedCounts: Record<string, number>;
	spawnedHorses: HorseData;
	anySpawned: true;
} {
	const data = HORSE_VALUES[slug];
	if (!data) throw new Error(`Unknown horse: ${slug}`);
	return {
		spawnedCounts: { [slug]: 1 },
		spawnedHorses: { [slug]: data },
		anySpawned: true,
	};
}

// MongoDB $inc upsert + coin roll.
async function applySpawnInventory(
	userId: string,
	spawnedCounts: Record<string, number>,
	channel: GuildTextBasedChannel,
): Promise<{
	inventory: IUserHorses;
	coinDropSize: number | undefined;
	newHorseSlugs: string[];
	// eslint-disable-next-line @typescript-eslint/no-restricted-types
} | null> {
	if (Object.keys(spawnedCounts).length === 0) return null;

	const existingInventory = await UserHorses.findOne({ userId }); // Yeah we'll optimize this later
	const previousHorseCounts = new Map<string, number>();
	const existingHorseEntries =
		existingInventory?.horses instanceof Map
			? [...existingInventory.horses]
			: Object.entries(existingInventory?.horses ?? {});

	for (const [slug, count] of existingHorseEntries) {
		previousHorseCounts.set(slug, Number(count) || 0);
	}

	const newHorseSlugs = Object.keys(spawnedCounts).filter(
		(slug) => (previousHorseCounts.get(slug) ?? 0) <= 0,
	);

	const inc: Record<string, number> = {};
	for (const [slug, count] of Object.entries(spawnedCounts)) {
		inc[`horses.${slug}`] = count;
	}

	let coinDropSize: number | undefined;
	if (Math.floor(Math.random() * config.COIN_CHANCE) === 0) {
		const dropSize = rollHorseCoinReward();
		inc.horseCoins = dropSize;
		coinDropSize = dropSize;
	}

	// Track last horse found (pick the first one)
	const firstSpawnedSlug = Object.keys(spawnedCounts)[0];

	const update: Record<string, unknown> = {
		$inc: inc,
		$setOnInsert: { userId },
		...(firstSpawnedSlug && {
			$set: { lastHorse: firstSpawnedSlug },
		}),
	};

	const inventory = await UserHorses.findOneAndUpdate(
		{ userId },
		update,
		{ upsert: true, new: true },
	);

	if (!inventory) return null;
	const spawnedEntries = Object.entries(spawnedCounts);
	let totalSpawns = 0;
	let totalSpawnsValue = 0;
	for (const [slug, count] of spawnedEntries) {
		totalSpawns += count;
		const horseValue = HORSE_VALUES[slug]?.value ?? 0;
		const spawnValue = horseValue * count;
		totalSpawnsValue += spawnValue;
	}

	await recordUserStatsAndNotify(
		userId,
		{
			increments: {
				"spawns.totalSpawns": totalSpawns,
				"spawns.totalSpawnsValue": totalSpawnsValue,
			},
			maxima: {
				"spawns.highestValueSpawn": Math.max(
					...spawnedEntries.map(
						([slug]) => HORSE_VALUES[slug]?.value ?? 0,
					),
				),
			},
		},
		async (payload) => channel.send(payload),
	);
	return { inventory, coinDropSize, newHorseSlugs };
}

type SpawnMessageOptions = {
	pingSetting: HorsesSpawnPingSetting;
	coinDropSize: number | undefined;
	newHorseSlugs: string[] | undefined;
	present?: { name: string; emoji: string } | undefined;
};

function shouldPingForHorse(
	pingSetting: HorsesSpawnPingSetting,
	horse: HorseData[string],
): boolean {
	return (
		pingSetting === "always" ||
		(pingSetting === "rare" &&
			horse.rarity >= config.RARE_THRESHOLD) ||
		(pingSetting === "very_rare" &&
			horse.rarity >= config.VERY_RARE_THRESHOLD)
	);
}

// Sends all spawn messages + coin notification via queue.
function sendSpawnMessages(
	userId: string,
	channel: GuildTextBasedChannel,
	spawnedHorses: HorseData,
	{
		pingSetting,
		coinDropSize,
		newHorseSlugs = [],
		present,
	}: SpawnMessageOptions,
): void {
	const newlyAddedHorseSet = new Set(newHorseSlugs);

	for (const [slug, data] of Object.entries(spawnedHorses)) {
		const shouldPing = shouldPingForHorse(pingSetting, data);
		const allowedMentions = {
			users: shouldPing ? [userId] : [],
			parse: [],
		};
		let prefix = "found the";
		let decoration = "";
		let hint = "";
		if (data.value > config.FLAIR_THRESHOLD_VALUE) {
			prefix = "found the ✨";
			decoration = "✨";
		}

		if (Math.random() < flavorTextChance) {
			hint = `\n-# ${randItem(rareFlavorText)}`;
		}

		queueMessage({
			channel,
			content: `<@${userId}> ${prefix} **${data.name}** ${decoration}!${hint}`,
			priority: 2,
			allowedMentions,
		}).catch((error: unknown) => {
			console.error(
				"QueueMessage error while spawning horse:",
				error,
			);
		});
		if (data.link) {
			queueMessage({
				channel,
				content: data.link,
				priority: 2,
			}).catch((error: unknown) => {
				console.error(
					"QueueMessage error while spawning horse:",
					error,
				);
			});
		}

		if (newlyAddedHorseSet.has(slug)) {
			queueMessage({
				channel,
				content: `<@${userId}> This is a new horse, **${data.name}**, that has been added to your completion!\n-# Use \`/horses collection\` to see your completion`,
				priority: 2,
				allowedMentions,
			}).catch((error: unknown) => {
				console.error(
					"QueueMessage error while sending new horse follow-up:",
					error,
				);
			});
		}
	}

	if (coinDropSize !== undefined) {
		const shouldPing = Object.values(spawnedHorses).some((data) =>
			shouldPingForHorse(pingSetting, data),
		);
		queueMessage({
			channel,
			content: `<@${userId}> acquired 🪙 **${coinDropSize} Horse Coins**!`,
			allowedMentions: {
				users: shouldPing ? [userId] : [],
				parse: [],
			},
		}).catch((error: unknown) => {
			console.error(
				"QueueMessage error while spawning horse:",
				error,
			);
		});
	}

	if (present) {
		queueMessage({
			channel,
			content: `Gustobot Santa has also gifted you a ${present.emoji}**${present.name}**!`,
			priority: 2,
			allowedMentions: { parse: [] },
		}).catch((error: unknown) => {
			console.error(
				"QueueMessage error while sending present gift:",
				error,
			);
		});
	}
}

async function shouldProcessHorseSpawn(
	message: Message,
): Promise<boolean> {
	if (!message.guild) return false;
	const now = Date.now();
	const messageText = message.content.trim().toLowerCase();
	let cache = await MessageCache.findOne({
		userId: message.author.id,
		guildId: message.guild.id,
	});
	cache ??= new MessageCache({
		userId: message.author.id,
		guildId: message.guild.id,
	});
	// Debounce check
	if (now - cache.lastMessageTime < config.DEBOUNCE_MS) {
		return false;
	}

	// Similarity check
	const isTooSimilar = cache.recentMessages.some(
		(previous) =>
			(stringSimilarity(previous, messageText) ?? 1) >=
			config.SIMILARITY_THRESHOLD,
	);
	if (isTooSimilar) {
		return false;
	}

	await MessageCache.findOneAndUpdate(
		{ userId: message.author.id, guildId: message.guild.id },
		{
			lastMessageTime: now,
			recentMessages: [
				messageText,
				...(cache.recentMessages ?? []),
			].slice(0, config.RECENT_MSG_COUNT),
		},
		{ upsert: true },
	);
	await recordUserStatsAndNotify(
		message.author.id,
		{
			increments: { "spawns.messagesCounted": 1 },
		},
		async (payload) => message.reply(payload),
	);

	return true;
}

// Force spawn: Bypasses opt-in, debounce, and enabled checks.
async function forceSpawnHorse(
	userId: string,
	guild: Guild,
	options?: { horseSlug?: string },
): Promise<{
	spawnedHorses: HorseData;
	// eslint-disable-next-line @typescript-eslint/no-restricted-types
	inventory: IUserHorses | null;
	coinDropSize: number | undefined;
}> {
	const hConfig = await HorseConfig.findOne({ guildId: guild.id });
	const targetChannel = hConfig?.channelId
		? await guild.channels
				.fetch(hConfig.channelId)
				.catch(() => null)
		: null;

	const channel = returnAsTextBased(targetChannel);
	if (channel instanceof Error) {
		throw new Error(`No valid channel for guild ${guild.id}`);
	}

	const { spawnedCounts, spawnedHorses, anySpawned } =
		options?.horseSlug
			? forceSingleHorse(options.horseSlug)
			: rollHorseSpawns(
					config.SPAWN_COEFFICIENT,
					config.ANTIINFLATOR,
				);

	const settings = await Settings.findOne(
		{ userId },
		{ horsesSpawnPing: 1, autoRelease: 1 },
	).lean();
	const horsesSpawnPing = settings?.horsesSpawnPing ?? "never";
	const isAutoRelease = settings?.autoRelease ?? true;
	const remainingSpawn = await applyAutoRelease(
		userId,
		channel,
		spawnedCounts,
		spawnedHorses,
		isAutoRelease,
	);

	const result = anySpawned
		? await applySpawnInventory(
				userId,
				remainingSpawn.spawnedCounts,
				channel,
			)
		: null;
	const present = await awardPresentForSpawn(userId, anySpawned);

	sendSpawnMessages(userId, channel, remainingSpawn.spawnedHorses, {
		pingSetting: horsesSpawnPing,
		coinDropSize: result?.coinDropSize,
		newHorseSlugs: result?.newHorseSlugs,
		present,
	});

	if (result?.inventory) {
		await conditionHorse(result.inventory, { channel });
	}

	// Explicitly track the forced horse only when it was awarded normally.
	if (
		result?.inventory &&
		options?.horseSlug &&
		Object.hasOwn(remainingSpawn.spawnedHorses, options.horseSlug)
	) {
		await UserHorses.findOneAndUpdate(
			{ userId },
			{ $set: { lastHorse: options.horseSlug } },
		);
	}

	return {
		spawnedHorses: remainingSpawn.spawnedHorses,
		inventory: result?.inventory ?? null,
		coinDropSize: result?.coinDropSize,
	};
}

// Main handler: Opt-in, debounce, enabled checks.
async function handleHorseSpawn(message: Message) {
	if (!message.guild) return;
	const now = Temporal.Now.instant();
	const hConfig = await HorseConfig.findOne({
		guildId: message.guild.id,
	});
	if (!hConfig?.enabled) {
		console.log(
			`[HORSE] Spawning disabled in ${message.guild.name}`,
		);
		await devLog(
			`[HORSE] Spawning disabled in ${message.guild.name} (${message.guild.id})`,
		);
		return;
	}

	const settings = await Settings.findOne(
		{ userId: message.author.id },
		{ horsesOptIn: 1, horsesSpawnPing: 1, autoRelease: 1 },
	).lean();
	const isHorsesOptIn = settings?.horsesOptIn ?? true;

	if (!isHorsesOptIn) {
		console.log(
			`Horse did not spawn because ${message.author.displayName} was opted out`,
		);
		return;
	}

	if (!(await shouldProcessHorseSpawn(message))) return;

	const horsesSpawnPing = settings?.horsesSpawnPing ?? "never";
	const isAutoRelease = settings?.autoRelease ?? true;
	const userEffects = await UserEffects.findOne({
		userId: message.author.id,
	});
	const globalEffects = await GlobalEffects.find({});
	const serverEffects = await ServerEffects.findOne({
		guildId: message.guild.id,
	});
	const allEffects = [
		...(userEffects?.effects ?? []),
		...globalEffects,
		...(serverEffects?.effects ?? []),
	];
	const effects: IEffect[] = allEffects.filter(
		(effect) =>
			Temporal.Instant.compare(effect.endTimeTemporal, now) >=
				0 && effect.category === "spawns",
	);
	const targetChannel = await message.guild.channels
		.fetch(hConfig.channelId)
		.catch(() => message.channel);

	const { spawnedCounts, spawnedHorses, anySpawned } =
		rollHorseSpawns(
			config.SPAWN_COEFFICIENT,
			config.ANTIINFLATOR,
			effects,
		);

	for (const data of Object.values(spawnedHorses)) {
		console.log(
			`[HORSE] ${message.author.tag} spawned ${data.name} in guild ${message.guild.name} (${message.guild.id})!`,
		);
	}

	const castedChannel = returnAsTextBased(targetChannel);
	if (castedChannel instanceof Error) return;

	const remainingSpawn = await applyAutoRelease(
		message.author.id,
		castedChannel,
		spawnedCounts,
		spawnedHorses,
		isAutoRelease,
	);

	const result = anySpawned
		? await applySpawnInventory(
				message.author.id,
				remainingSpawn.spawnedCounts,
				castedChannel,
			)
		: null;
	const present = await awardPresentForSpawn(
		message.author.id,
		anySpawned,
	);

	sendSpawnMessages(
		message.author.id,
		castedChannel,
		remainingSpawn.spawnedHorses,
		{
			pingSetting: horsesSpawnPing,
			coinDropSize: result?.coinDropSize,
			newHorseSlugs: result?.newHorseSlugs,
			present,
		},
	);

	if (result?.inventory) {
		await conditionHorse(result.inventory, {
			channel: castedChannel,
		});
	}
}

export { forceSpawnHorse };
export default handleHorseSpawn;
