import { Buffer } from "node:buffer";
import mongoose from "mongoose";
import type { ApplicationEmoji } from "discord.js";
import { discordTimestamp } from "../lib/helpers/time-helpers.js";
import {
	ServerEffects,
	TrainedHorses,
	UserEffects,
	UserHorses,
	UserItems,
} from "../lib/models.js";
import { immutConfig } from "../lib/config.js";
import { horseName } from "../lib/helpers/horse-funcs.js";
import { getEmoji } from "../lib/helpers/emoji-helpers.js";
import {
	randInt,
	randItem,
	randSample,
} from "../lib/helpers/random-helpers.js";
import { castAsHorseData } from "../type-utils.js";
import rawHorseValues from "./horses.json" with { type: "json" };

export type ItemCheckInput =
	"lastUse" | "userId" | "guildId" | "customData";
export type ItemEffectInput =
	"lastUse" | "userId" | "guildId" | "customData";
type ItemEffectTarget =
	| "itemInventory"
	| "horseInventory"
	| "trainedHorseInventory"
	| "horseCoins"
	| "userEffects"
	| "globalEffects"
	| "serverEffects";
const SPAWN_BOOSTER_STACKING_GROUP = "spawn_booster";
type PassFail =
	| { value: true }
	| { value: false; reasonSlug: string; reason: string };

function isUnknownMap(
	input: unknown,
): input is Map<unknown, unknown> {
	return input instanceof Map;
}

function isStringKeyedRecord(
	input: unknown,
): input is Record<string, unknown> {
	return (
		typeof input === "object" &&
		input !== null &&
		!Array.isArray(input) &&
		!isUnknownMap(input)
	);
}

function humanizeCustomDataKey(key: string): string {
	return key
		.split("_")
		.map((word) =>
			word.length > 0
				? `${word.charAt(0).toLocaleUpperCase()}${word.slice(1)}`
				: word,
		)
		.join(" ");
}

export type TrainedHorseGiftData = {
	id: string;
	name: string;
	breed: string;
	speed: number;
	speedModifier: number;
	xp: number;
};

export function encodeTrainedHorseGiftKey(
	horse: TrainedHorseGiftData,
): string {
	return `trained_${Buffer.from(
		JSON.stringify(horse),
		"utf8",
	).toString("base64url")}`;
}

export function decodeTrainedHorseGiftKey(
	key: string,
): TrainedHorseGiftData | undefined {
	if (!key.startsWith("trained_") || key.length <= 8) {
		return undefined;
	}

	try {
		const horse = JSON.parse(
			Buffer.from(key.slice(8), "base64url").toString("utf8"),
		) as Partial<TrainedHorseGiftData>;
		if (
			typeof horse.id !== "string" ||
			typeof horse.name !== "string" ||
			horse.name.trim().length === 0 ||
			horse.name.length > 100 ||
			typeof horse.breed !== "string" ||
			horse.breed.trim().length === 0 ||
			!isRegisteredHorseSlug(horse.breed) ||
			typeof horse.speed !== "number" ||
			!Number.isFinite(horse.speed) ||
			horse.speed < 0 ||
			typeof horse.speedModifier !== "number" ||
			!Number.isFinite(horse.speedModifier) ||
			typeof horse.xp !== "number" ||
			!Number.isSafeInteger(horse.xp) ||
			horse.xp < 0
		) {
			return undefined;
		}

		return horse as TrainedHorseGiftData;
	} catch {
		return undefined;
	}
}

class Item<
	CheckInputs extends ItemCheckInput[],
	EffectInputs extends ItemEffectInput[],
> {
	constructor(
		public readonly config: {
			slug: string;
			name: string;
			description: string;
			checkInputs: CheckInputs;
			effectInputs: EffectInputs;
			effectTargets: ItemEffectTarget[];
			visibleProps: (
				data: ReadonlyMap<string, number>,
			) => readonly string[];
			customDataKeyName?: (key: string) => string;
			emojiName?: string;
			check: (
				data: Record<CheckInputs[number], unknown>,
				session?: mongoose.ClientSession,
			) => Promise<PassFail>;
			effects: (
				data: Record<EffectInputs[number], unknown>,
				session?: mongoose.ClientSession,
			) => Promise<string>;
			cooldown?: number;
			effectsDuration?: number;
			stackingGroup?: string;
			consumable: boolean;
			stackable: boolean;
			customizable: boolean;
		},
	) {
		const {
			consumable,
			cooldown,
			stackable,
			checkInputs,
			effectsDuration,
		} = config;
		if (!config.customDataKeyName) {
			this.config.customDataKeyName = (key: string) => key;
		}

		if (!consumable && !checkInputs.includes("lastUse")) {
			throw new Error(
				"If the item is not consumed on use, one of the check targets must be lastUse",
			);
		}

		if (!consumable && !cooldown) {
			throw new Error(
				"If the item is not consumed on use, there must be a cooldown",
			);
		}

		if (!stackable && !effectsDuration) {
			throw new Error(
				"If the item is not stackable, there must be a specified effects duration (in seconds)",
			);
		}

		if (!stackable && !checkInputs.includes("userId")) {
			throw new Error(
				"If the item is not stackable, one of the check inputs must be userId",
			);
		}
	}

	public async isUsable(
		data: Record<CheckInputs[number], unknown>,
		session?: mongoose.ClientSession,
	): Promise<PassFail> {
		const {
			consumable,
			cooldown,
			stackable,
			slug,
			stackingGroup,
			check,
		} = this.config;
		if (!consumable) {
			if (
				!("lastUse" in data) ||
				!(data.lastUse instanceof Temporal.Instant)
			) {
				throw new Error(
					"Data requires a lastUse property that is a Temporal.Instant",
				);
			}

			const cooldownEnd = data.lastUse.add({
				seconds: cooldown,
			});

			if (
				Temporal.Instant.compare(
					cooldownEnd,
					Temporal.Now.instant(),
				) > 0
			) {
				return {
					value: false,
					reasonSlug: "cooldown",
					reason: `The cooldown will end ${discordTimestamp(cooldownEnd.toZonedDateTimeISO("America/New_York"), "relative")}`,
				};
			}
		}

		if (!stackable) {
			if (!("userId" in data)) {
				throw new Error("Data requires a userId property");
			}

			const { userId } = data;

			const userEffects = await UserEffects.findOne(
				{ userId },
				{ effects: 1 },
				{ ...(session && { session }) },
			);
			const effects = userEffects?.effects;
			const stackingValues = stackingGroup
				? [
						stackingGroup,
						...Object.values(allItems)
							.filter(
								(item) =>
									item.config.stackingGroup ===
									stackingGroup,
							)
							.map((item) => item.config.slug),
					]
				: [slug];
			const now = Temporal.Now.instant();

			const hasItemEffects = effects?.some(
				(effect) =>
					effect.category === "description" &&
					effect.type === "item_effect" &&
					typeof effect.value === "string" &&
					stackingValues.includes(effect.value) &&
					Temporal.Instant.compare(
						effect.endTimeTemporal,
						now,
					) >= 0,
			);
			if (hasItemEffects) {
				return {
					value: false,
					reasonSlug: "stacking",
					reason: stackingGroup
						? "You cannot use a booster while another booster is active. Wait until its effect expires."
						: "You cannot stack the effects of multiple of these.\nTry to use this when the effects of the previous one expires.",
				};
			}
		}

		return check(data, session);
	}

	public async applyEffects(
		data: Record<EffectInputs[number], unknown>,
		session?: mongoose.ClientSession,
	): Promise<string> {
		const {
			effects,
			stackable,
			slug,
			stackingGroup,
			effectsDuration,
		} = this.config;
		const response = await effects(data, session);
		if (stackable) return response;
		if (!("userId" in data) || typeof data.userId !== "string") {
			throw new Error(
				"Data requires a userId property that is a string.",
			);
		}

		if (!effectsDuration) {
			throw new Error(
				"Failed to create the description effect that prevents stacking, since this item appears to be malformed",
			);
		}

		const { userId } = data;
		const now = Temporal.Now.instant();
		await UserEffects.findOneAndUpdate(
			{ userId },
			{
				$push: {
					effects: {
						category: "description",
						type: "item_effect",
						value: stackingGroup ?? slug,
						startTime: new Date(now.epochMilliseconds),
						endTime: new Date(
							now.add({ seconds: effectsDuration })
								.epochMilliseconds,
						),
					},
				},
			},
			{
				setDefaultsOnInsert: true,
				upsert: true,
				...(session && { session }),
			},
		);

		return response;
	}

	public async use(
		data: Record<EffectInputs[number], unknown>,
		itemId?: mongoose.Types.ObjectId,
		session?: mongoose.ClientSession,
	) {
		const { consumable, customizable, slug } = this.config;
		const ownedSession =
			session ?? (await mongoose.startSession());

		try {
			const useInSession = async () => {
				if (consumable) {
					if (
						!("userId" in data) ||
						typeof data.userId !== "string"
					) {
						throw new Error(
							"Data requires a userId property that is a string",
						);
					}

					if (customizable) {
						if (!itemId) {
							throw new Error(
								"An itemId must be inputted for consumable, customizable items",
							);
						}

						const doc = await UserItems.findOneAndUpdate(
							{
								userId: data.userId,
								"customizableItems._id": itemId,
							},
							{
								$pull: {
									customizableItems: {
										_id: itemId,
									},
								},
							},
							{ session: ownedSession },
						);
						if (!doc) {
							throw new Error(
								"The item has already been used.",
							);
						}
					} else {
						const doc = await UserItems.findOneAndUpdate(
							{
								userId: data.userId,
								[`basicItems.${slug}`]: { $gt: 0 },
							},
							{
								$inc: { [`basicItems.${slug}`]: -1 },
							},
							{ session: ownedSession },
						);
						if (!doc) {
							throw new Error(
								"You do not have any of those items anymore.",
							);
						}
					}
				} else if (!consumable) {
					if (
						!("userId" in data) ||
						typeof data.userId !== "string"
					) {
						throw new Error(
							"Data requires a userId property that is a string",
						);
					}

					if (customizable && !itemId) {
						throw new Error(
							"An itemId must be inputted for customizable items",
						);
					}

					const lastUsed = Temporal.Now.instant();
					if (customizable) {
						const result = await UserItems.updateOne(
							{
								userId: data.userId,
								"customizableItems._id": itemId,
							},
							{
								$set: {
									"customizableItems.$.lastUsed":
										new Date(
											lastUsed.epochMilliseconds,
										),
								},
							},
							{ session: ownedSession },
						);
						if (result.matchedCount === 0) {
							throw new Error(
								"The item is no longer in your inventory.",
							);
						}
					} else {
						await UserItems.findOneAndUpdate(
							{ userId: data.userId },
							{
								$set: {
									[`basicItemLastUsed.${slug}`]:
										new Date(
											lastUsed.epochMilliseconds,
										),
								},
							},
							{
								upsert: true,
								setDefaultsOnInsert: true,
								session: ownedSession,
							},
						);
					}
				}

				return this.applyEffects(data, ownedSession);
			};

			return session
				? await useInSession()
				: await ownedSession.withTransaction(useInSession);
		} finally {
			if (!session) {
				await ownedSession.endSession();
			}
		}
	}
}

type SpawnEffectScope = "user" | "server";

const HORSE_VALUES = castAsHorseData(rawHorseValues);

export function isRegisteredHorseSlug(slug: string): boolean {
	return Object.hasOwn(HORSE_VALUES, slug);
}

const SPAWNABLE_HORSE_SLUGS = Object.entries(HORSE_VALUES)
	.filter(([, horse]) => horse.spawn !== false)
	.map(([slug]) => slug);

async function addSpawnEffects(options: {
	scope: SpawnEffectScope;
	id: string;
	targets: string[];
	multiplier: number;
	durationSeconds: number;
	session?: mongoose.ClientSession;
}): Promise<void> {
	const {
		scope,
		id,
		targets,
		multiplier,
		durationSeconds,
		session,
	} = options;
	const now = Temporal.Now.instant();
	const endTime = new Date(
		now.add({ seconds: durationSeconds }).epochMilliseconds,
	);
	const effects = targets.map((target) => ({
		category: "spawns" as const,
		type: `*${target}`,
		value: multiplier,
		startTime: new Date(now.epochMilliseconds),
		endTime,
	}));

	if (scope === "server") {
		await ServerEffects.findOneAndUpdate(
			{ guildId: id },
			{ $push: { effects: { $each: effects } } },
			{
				upsert: true,
				setDefaultsOnInsert: true,
				...(session && { session }),
			},
		);
		return;
	}

	await UserEffects.findOneAndUpdate(
		{ userId: id },
		{ $push: { effects: { $each: effects } } },
		{
			upsert: true,
			setDefaultsOnInsert: true,
			...(session && { session }),
		},
	);
}

function createSpawnBooster(options: {
	slug: string;
	name: string;
	description: string;
	multiplier: number;
	durationSeconds: number;
	scope?: SpawnEffectScope;
	randomHorseCount?: number;
}) {
	const scope = options.scope ?? "user";
	const checkInputs =
		scope === "server"
			? (["userId", "guildId"] as const)
			: (["userId"] as const);
	const effectTargets =
		scope === "server"
			? (["userEffects", "serverEffects"] as const)
			: (["userEffects"] as const);

	return new Item({
		slug: options.slug,
		emojiName: options.slug,
		stackingGroup: SPAWN_BOOSTER_STACKING_GROUP,
		name: options.name,
		description: options.description,
		checkInputs: [...checkInputs],
		effectInputs: [...checkInputs],
		effectTargets: [...effectTargets],
		effectsDuration: options.durationSeconds,
		async check(data) {
			return scope === "server" &&
				typeof data.guildId !== "string"
				? {
						value: false,
						reasonSlug: "guild_only",
						reason: "This item can only be used in a server.",
					}
				: { value: true };
		},
		async effects(data, session) {
			const id =
				scope === "server" ? data.guildId : data.userId;
			if (typeof id !== "string") {
				throw new TypeError(
					`A ${scope === "server" ? "guild ID" : "user ID"} is required to use ${options.name}.`,
				);
			}

			const targets = options.randomHorseCount
				? randSample(
						SPAWNABLE_HORSE_SLUGS,
						options.randomHorseCount,
					)
				: ["all"];
			if (targets.length === 0) {
				throw new Error(
					`No eligible horses are available for ${options.name}.`,
				);
			}

			await addSpawnEffects({
				scope,
				id,
				targets,
				multiplier: options.multiplier,
				durationSeconds: options.durationSeconds,
				...(session && { session }),
			});

			const targetDescription =
				targets[0] === "all"
					? "all horses"
					: targets
							.map((slug) => horseName(slug))
							.join(", ");
			const scopeDescription =
				scope === "server" ? "on this server" : "for you";
			return `Spawn rate for ${targetDescription} is boosted ${options.multiplier}x ${scopeDescription} for ${options.durationSeconds / 60} minutes.`;
		},
		customizable: false,
		visibleProps: () => [],
		stackable: false,
		consumable: true,
	});
}

export const testItem = new Item({
	slug: "test_item",
	name: "Test Item",
	description: "For testing. Not customizable.",
	checkInputs: ["userId"],
	effectInputs: ["userId"],
	effectTargets: ["userEffects", "horseInventory"],
	visibleProps: () => [],
	customDataKeyName: humanizeCustomDataKey,
	emojiName: "test_item",
	effectsDuration: 10 * (immutConfig.MINUTE_MS / 1000),
	async check({ userId }, session) {
		const inventory = await UserHorses.findOne(
			{ userId },
			{ horses: 1 },
			{ ...(session && { session }) },
		);
		if ((inventory?.horses?.get("dung_beetle") ?? 0) < 2) {
			return {
				value: false,
				reasonSlug: "insufficient_dung_beetle",
				reason: "You do not have a sufficient number of dung beetles.",
			};
		}

		return { value: true };
	},
	async effects({ userId }, session) {
		const effectsDuration = 10 * 60;
		const now = Temporal.Now.instant();
		await UserEffects.findOneAndUpdate(
			{ userId },
			{
				$push: {
					effects: {
						category: "spawns",
						type: "=dung_beetle",
						value: 1,
						startTime: new Date(now.epochMilliseconds),
						endTime: new Date(
							now.add({ seconds: effectsDuration })
								.epochMilliseconds,
						),
					},
				},
			},
			{
				setDefaultsOnInsert: true,
				upsert: true,
				...(session && { session }),
			},
		);
		await UserHorses.findOneAndUpdate(
			{ userId },
			{
				$inc: {
					"horses.dung_beetle": 1,
				},
			},
			{
				setDefaultsOnInsert: true,
				upsert: true,
				...(session && { session }),
			},
		);
		return "You have found one dung beetle!\nYou will also now always get dung beetles for 10 minutes";
	},
	consumable: true,
	stackable: false,
	customizable: false,
});

export const gift = new Item({
	slug: "gift_present",
	name: "Wrapped Gift",
	description: "You have a gift! Use the item to unwrap it!",
	emojiName: "gift",
	consumable: true,
	stackable: true,
	customizable: true,
	checkInputs: [],
	effectInputs: ["userId", "customData"],
	effectTargets: [
		"horseInventory",
		"trainedHorseInventory",
		"horseCoins",
		"itemInventory",
	],
	visibleProps: () => [],
	customDataKeyName(key) {
		const [category, ...slugParts] = key.split("_");
		const slug = slugParts.join("_");
		const trainedHorse = decodeTrainedHorseGiftKey(key);
		if (trainedHorse) {
			return `${trainedHorse.name} (trained horse)`;
		}

		if (key === "horse_coin") {
			return "Horse coins";
		}

		if (category === "horse" && slug) {
			const name = horseName(slug);
			return `${name === slug ? humanizeCustomDataKey(slug) : name} (horse)`;
		}

		if (category === "item" && slug) {
			const name = itemName(slug);
			return name === slug ? humanizeCustomDataKey(slug) : name;
		}

		return humanizeCustomDataKey(key);
	},
	check: async () => ({ value: true }),
	async effects(data, session) {
		const { customData, userId } = data;
		if (typeof userId !== "string") {
			throw new TypeError("userId must be a string");
		}

		const entries: Array<[string, unknown]> = [];
		if (isUnknownMap(customData)) {
			for (const [key, value] of customData) {
				if (typeof key !== "string") {
					throw new TypeError(
						"Gift content keys must be strings.",
					);
				}

				entries.push([key, value]);
			}
		} else if (isStringKeyedRecord(customData)) {
			for (const entry of Object.entries(customData)) {
				entries.push(entry);
			}
		} else {
			throw new TypeError(
				"Gift contents must be a map or an object.",
			);
		}

		const horses: Array<[string, number]> = [];
		const trainedHorses: TrainedHorseGiftData[] = [];
		const items: Array<[string, number]> = [];
		let horseCoins = 0;
		for (const [key, value] of entries) {
			if (
				typeof value !== "number" ||
				!Number.isSafeInteger(value) ||
				value < 1
			) {
				throw new TypeError(
					"Gift quantities must be positive integers.",
				);
			}

			const trainedHorse = decodeTrainedHorseGiftKey(key);
			if (trainedHorse) {
				if (value !== 1) {
					throw new TypeError(
						"A trained horse gift entry must have quantity 1.",
					);
				}

				trainedHorses.push(trainedHorse);
			} else if (key === "horse_coin") {
				horseCoins = value;
			} else if (key.startsWith("horse_") && key.length > 6) {
				const horseSlug = key.slice(6);
				if (!isRegisteredHorseSlug(horseSlug)) {
					throw new TypeError(
						`Invalid gift horse: ${horseSlug}`,
					);
				}

				horses.push([horseSlug, value]);
			} else if (key.startsWith("item_") && key.length > 5) {
				items.push([key.slice(5), value]);
			} else {
				throw new TypeError(
					`Invalid gift content key: ${key}`,
				);
			}
		}

		if (entries.length === 0) {
			throw new TypeError(
				"A gift must contain at least one item.",
			);
		}

		if (horses.length > 0) {
			await UserHorses.findOneAndUpdate(
				{ userId },
				{
					$inc: Object.fromEntries(
						horses.map(([key, value]) => [
							`horses.${key}`,
							value,
						]),
					),
				},
				{
					upsert: true,
					setDefaultsOnInsert: true,
					...(session && { session }),
				},
			);
		}

		if (trainedHorses.length > 0) {
			const existingNameQuery = TrainedHorses.find(
				{ ownerId: userId },
				{ name: 1 },
			).lean();
			const existingNames = await (session
				? existingNameQuery.session(session)
				: existingNameQuery);
			const existingNameSet = new Set(
				existingNames
					.map((horse) =>
						typeof horse.name === "string"
							? horse.name.trim().toLocaleLowerCase()
							: "",
					)
					.filter((name) => name.length > 0),
			);
			for (const horse of trainedHorses) {
				const normalizedName = horse.name
					.trim()
					.toLocaleLowerCase();
				if (
					normalizedName.length === 0 ||
					existingNameSet.has(normalizedName)
				) {
					throw new TypeError(
						`A trained horse named ${horse.name} already exists or the name is invalid.`,
					);
				}

				existingNameSet.add(normalizedName);
			}

			await TrainedHorses.create(
				trainedHorses.map((horse) => ({
					ownerId: userId,
					name: horse.name,
					breed: horse.breed,
					speed: horse.speed,
					speedModifier: horse.speedModifier,
					xp: horse.xp,
				})),
				session ? { session } : {},
			);
		}

		if (horseCoins > 0) {
			const HORSE_COIN_MAX = 9_007_199_254_740_991;
			const existingBalanceQuery = UserHorses.findOne({
				userId,
			});
			const existingBalance = await (session
				? existingBalanceQuery.session(session)
				: existingBalanceQuery);
			const currentBalance = existingBalance?.horseCoins ?? 0;
			if (
				!Number.isSafeInteger(currentBalance) ||
				!Number.isSafeInteger(currentBalance + horseCoins) ||
				currentBalance + horseCoins > HORSE_COIN_MAX
			) {
				throw new RangeError(
					"Adding these horse coins would exceed the maximum balance.",
				);
			}

			const coinResult = await UserHorses.updateOne(
				{
					userId,
					$or: [
						{ horseCoins: { $exists: false } },
						{
							horseCoins: {
								$lte: HORSE_COIN_MAX - horseCoins,
							},
						},
					],
				},
				{ $inc: { horseCoins } },
				{
					upsert: true,
					setDefaultsOnInsert: true,
					...(session && { session }),
				},
			);
			if (
				coinResult.matchedCount !== 1 &&
				coinResult.upsertedCount !== 1
			) {
				throw new RangeError(
					"Adding these horse coins would exceed the maximum balance.",
				);
			}
		}

		if (items.length > 0) {
			await UserItems.findOneAndUpdate(
				{ userId },
				{
					$inc: Object.fromEntries(
						items.map(([key, value]) => [
							`basicItems.${key}`,
							value,
						]),
					),
				},
				{
					upsert: true,
					setDefaultsOnInsert: true,
					...(session && { session }),
				},
			);
		}

		return (
			`Inside the ${await getItemEmojiText("gift_present")}gift, you received:\n` +
			[
				...horses.map(
					([key, value]) =>
						`🐎 ${value}x ${horseName(key)}`,
				),
				...trainedHorses.map(
					(horse) =>
						`🐎 ${horse.name} (${horseName(horse.breed)})`,
				),
				...(horseCoins > 0
					? [`🪙 ${horseCoins} Horse Coins`]
					: []),
				...(await Promise.all(
					items.map(
						async ([key, value]) =>
							`${await getItemEmojiText(key)}${value}x ${itemName(key)}`,
					),
				)),
			].join("\n")
		);
	},
});

export const smallBoosterI = new Item({
	slug: "small_booster_i",
	emojiName: "small_booster_i",
	stackingGroup: SPAWN_BOOSTER_STACKING_GROUP,
	name: "Small Booster I",
	description: "Boosts your horse spawn rate by 30% for 2 minutes",
	checkInputs: ["userId"],
	effectInputs: ["userId"],
	effectTargets: ["userEffects"],
	effectsDuration: 2 * 60,
	check: async () => ({ value: true }),
	async effects({ userId }, session) {
		const duration = 2 * 60;
		const now = Temporal.Now.instant();
		await UserEffects.findOneAndUpdate(
			{ userId },
			{
				$push: {
					effects: {
						category: "spawns",
						type: "*all",
						value: 1.3,
						startTime: new Date(now.epochMilliseconds),
						endTime: new Date(
							now.add({ seconds: duration })
								.epochMilliseconds,
						),
					},
				},
			},
			{
				upsert: true,
				setDefaultsOnInsert: true,
				...(session && { session }),
			},
		);
		return "For you, all horses will spawn 30% more frequently for 2 whole minutes, wow";
	},
	customizable: false,
	visibleProps: () => [],
	stackable: false,
	consumable: true,
});

export const smallBoosterII = new Item({
	slug: "small_booster_ii",
	emojiName: "small_booster_ii",
	stackingGroup: SPAWN_BOOSTER_STACKING_GROUP,
	name: "Small Booster II",
	description: "Boosts your horse spawn rate by 40% for 4 minutes",
	checkInputs: ["userId"],
	effectInputs: ["userId"],
	effectTargets: ["userEffects"],
	effectsDuration: 4 * 60,
	check: async () => ({ value: true }),
	async effects({ userId }, session) {
		const duration = 4 * 60;
		const now = Temporal.Now.instant();
		await UserEffects.findOneAndUpdate(
			{ userId },
			{
				$push: {
					effects: {
						category: "spawns",
						type: "*all",
						value: 1.4,
						startTime: new Date(now.epochMilliseconds),
						endTime: new Date(
							now.add({ seconds: duration })
								.epochMilliseconds,
						),
					},
				},
			},
			{
				upsert: true,
				setDefaultsOnInsert: true,
				...(session && { session }),
			},
		);
		return "For you, all horses will spawn 40% more frequently for 4 whole minutes, wow";
	},
	customizable: false,
	visibleProps: () => [],
	stackable: false,
	consumable: true,
});

export const smallBoosterIII = new Item({
	slug: "small_booster_iii",
	emojiName: "small_booster_iii",
	stackingGroup: SPAWN_BOOSTER_STACKING_GROUP,
	name: "Small Booster III",
	description: "Boosts your horse spawn rate by 50% for 6 minutes",
	checkInputs: ["userId"],
	effectInputs: ["userId"],
	effectTargets: ["userEffects"],
	effectsDuration: 6 * 60,
	check: async () => ({ value: true }),
	async effects({ userId }, session) {
		const duration = 6 * 60;
		const now = Temporal.Now.instant();
		await UserEffects.findOneAndUpdate(
			{ userId },
			{
				$push: {
					effects: {
						category: "spawns",
						type: "*all",
						value: 1.5,
						startTime: new Date(now.epochMilliseconds),
						endTime: new Date(
							now.add({ seconds: duration })
								.epochMilliseconds,
						),
					},
				},
			},
			{
				upsert: true,
				setDefaultsOnInsert: true,
				...(session && { session }),
			},
		);
		return "For you, all horses will spawn 50% more frequently for 6 whole minutes, wow";
	},
	customizable: false,
	visibleProps: () => [],
	stackable: false,
	consumable: true,
});

export const mediumBoosterI = new Item({
	slug: "medium_booster_i",
	emojiName: "medium_booster_i",
	stackingGroup: SPAWN_BOOSTER_STACKING_GROUP,
	name: "Medium Booster I",
	description: "Boosts your horse spawn rate by 100% for 4 minutes",
	checkInputs: ["userId"],
	effectInputs: ["userId"],
	effectTargets: ["userEffects"],
	effectsDuration: 4 * 60,
	check: async () => ({ value: true }),
	async effects({ userId }, session) {
		const duration = 4 * 60;
		const now = Temporal.Now.instant();
		await UserEffects.findOneAndUpdate(
			{ userId },
			{
				$push: {
					effects: {
						category: "spawns",
						type: "*all",
						value: 2,
						startTime: new Date(now.epochMilliseconds),
						endTime: new Date(
							now.add({ seconds: duration })
								.epochMilliseconds,
						),
					},
				},
			},
			{
				upsert: true,
				setDefaultsOnInsert: true,
				...(session && { session }),
			},
		);
		return "For you, all horses will spawn 100% more frequently for 4 whole minutes, wow";
	},
	customizable: false,
	visibleProps: () => [],
	stackable: false,
	consumable: true,
});

export const mediumBoosterII = new Item({
	slug: "medium_booster_ii",
	emojiName: "medium_booster_ii",
	stackingGroup: SPAWN_BOOSTER_STACKING_GROUP,
	name: "Medium Booster II",
	description: "Boosts your horse spawn rate by 100% for 6 minutes",
	checkInputs: ["userId"],
	effectInputs: ["userId"],
	effectTargets: ["userEffects"],
	effectsDuration: 6 * 60,
	check: async () => ({ value: true }),
	async effects({ userId }, session) {
		const duration = 6 * 60;
		const now = Temporal.Now.instant();
		await UserEffects.findOneAndUpdate(
			{ userId },
			{
				$push: {
					effects: {
						category: "spawns",
						type: "*all",
						value: 2,
						startTime: new Date(now.epochMilliseconds),
						endTime: new Date(
							now.add({ seconds: duration })
								.epochMilliseconds,
						),
					},
				},
			},
			{
				upsert: true,
				setDefaultsOnInsert: true,
				...(session && { session }),
			},
		);
		return "For you, all horses will spawn 100% more frequently for 6 whole minutes, wow";
	},
	customizable: false,
	visibleProps: () => [],
	stackable: false,
	consumable: true,
});

export const mediumBoosterIII = new Item({
	slug: "medium_booster_iii",
	emojiName: "medium_booster_iii",
	stackingGroup: SPAWN_BOOSTER_STACKING_GROUP,
	name: "Medium Booster III",
	description: "Boosts your horse spawn rate by 100% for 8 minutes",
	checkInputs: ["userId"],
	effectInputs: ["userId"],
	effectTargets: ["userEffects"],
	effectsDuration: 8 * 60,
	check: async () => ({ value: true }),
	async effects({ userId }, session) {
		const duration = 8 * 60;
		const now = Temporal.Now.instant();
		await UserEffects.findOneAndUpdate(
			{ userId },
			{
				$push: {
					effects: {
						category: "spawns",
						type: "*all",
						value: 2,
						startTime: new Date(now.epochMilliseconds),
						endTime: new Date(
							now.add({ seconds: duration })
								.epochMilliseconds,
						),
					},
				},
			},
			{
				upsert: true,
				setDefaultsOnInsert: true,
				...(session && { session }),
			},
		);
		return "For you, all horses will spawn 100% more frequently for 8 whole minutes, wow";
	},
	customizable: false,
	visibleProps: () => [],
	stackable: false,
	consumable: true,
});

export const largeBoosterI = new Item({
	slug: "large_booster_i",
	emojiName: "large_booster_i",
	stackingGroup: SPAWN_BOOSTER_STACKING_GROUP,
	name: "Large Booster I",
	description: "Boosts your horse spawn rate by 150% for 8 minutes",
	checkInputs: ["userId"],
	effectInputs: ["userId"],
	effectTargets: ["userEffects"],
	effectsDuration: 8 * 60,
	check: async () => ({ value: true }),
	async effects({ userId }, session) {
		const duration = 8 * 60;
		const now = Temporal.Now.instant();
		await UserEffects.findOneAndUpdate(
			{ userId },
			{
				$push: {
					effects: {
						category: "spawns",
						type: "*all",
						value: 2.5,
						startTime: new Date(now.epochMilliseconds),
						endTime: new Date(
							now.add({ seconds: duration })
								.epochMilliseconds,
						),
					},
				},
			},
			{
				upsert: true,
				setDefaultsOnInsert: true,
				...(session && { session }),
			},
		);
		return "For you, all horses will spawn 150% more frequently for 8 whole minutes, wow";
	},
	customizable: false,
	visibleProps: () => [],
	stackable: false,
	consumable: true,
});

export const largeBoosterII = new Item({
	slug: "large_booster_ii",
	emojiName: "large_booster_ii",
	stackingGroup: SPAWN_BOOSTER_STACKING_GROUP,
	name: "Large Booster II",
	description:
		"Boosts your horse spawn rate by 150% for 12 minutes",
	checkInputs: ["userId"],
	effectInputs: ["userId"],
	effectTargets: ["userEffects"],
	effectsDuration: 12 * 60,
	check: async () => ({ value: true }),
	async effects({ userId }, session) {
		const duration = 12 * 60;
		const now = Temporal.Now.instant();
		await UserEffects.findOneAndUpdate(
			{ userId },
			{
				$push: {
					effects: {
						category: "spawns",
						type: "*all",
						value: 2.5,
						startTime: new Date(now.epochMilliseconds),
						endTime: new Date(
							now.add({ seconds: duration })
								.epochMilliseconds,
						),
					},
				},
			},
			{
				upsert: true,
				setDefaultsOnInsert: true,
				...(session && { session }),
			},
		);
		return "For you, all horses will spawn 150% more frequently for 12 whole minutes, wow";
	},
	customizable: false,
	visibleProps: () => [],
	stackable: false,
	consumable: true,
});

export const largeBoosterIII = new Item({
	slug: "large_booster_iii",
	emojiName: "large_booster_iii",
	stackingGroup: SPAWN_BOOSTER_STACKING_GROUP,
	name: "Large Booster III",
	description:
		"Boosts your horse spawn rate by 150% for 15 minutes",
	checkInputs: ["userId"],
	effectInputs: ["userId"],
	effectTargets: ["userEffects"],
	effectsDuration: 15 * 60,
	check: async () => ({ value: true }),
	async effects({ userId }, session) {
		const duration = 15 * 60;
		const now = Temporal.Now.instant();
		await UserEffects.findOneAndUpdate(
			{ userId },
			{
				$push: {
					effects: {
						category: "spawns",
						type: "*all",
						value: 2.5,
						startTime: new Date(now.epochMilliseconds),
						endTime: new Date(
							now.add({ seconds: duration })
								.epochMilliseconds,
						),
					},
				},
			},
			{
				upsert: true,
				setDefaultsOnInsert: true,
				...(session && { session }),
			},
		);
		return "For you, all horses will spawn 150% more frequently for 15 whole minutes, wow";
	},
	customizable: false,
	visibleProps: () => [],
	stackable: false,
	consumable: true,
});

export const oldChristmasySock = new Item({
	slug: "old_christmasy_sock",
	name: "Old Christmasy Sock",
	emojiName: "christmas_sock",
	description:
		"Does nothing. When used, it gives you the sock back.",
	checkInputs: [],
	effectInputs: ["userId"],
	effectTargets: ["itemInventory"],
	async check() {
		return { value: true };
	},
	async effects({ userId }, session) {
		await UserItems.findOneAndUpdate(
			{ userId },
			{ $inc: { "basicItems.old_christmasy_sock": 1 } },
			{
				upsert: true,
				setDefaultsOnInsert: true,
				...(session && { session }),
			},
		);
		return "Nothing happens. You get the old Christmasy sock back.";
	},
	customizable: false,
	visibleProps: () => [],
	stackable: true,
	consumable: true,
});

export const serverBooster = createSpawnBooster({
	slug: "server_booster",
	name: "Server Booster",
	description:
		"Boosts this server's spawn rate for all horses by 50% for 10 minutes.",
	multiplier: 1.5,
	durationSeconds: 10 * 60,
	scope: "server",
});

export const randomBoosterI = createSpawnBooster({
	slug: "random_booster_i",
	name: "Random Booster I",
	description:
		"Boosts a random horse's spawn rate by 1.5x for 10 minutes.",
	multiplier: 1.5,
	durationSeconds: 10 * 60,
	randomHorseCount: 1,
});

export const randomBoosterII = createSpawnBooster({
	slug: "random_booster_ii",
	name: "Random Booster II",
	description:
		"Boosts 2 random horses' spawn rates by 2x for 15 minutes.",
	multiplier: 2,
	durationSeconds: 15 * 60,
	randomHorseCount: 2,
});

export const randomBoosterIII = createSpawnBooster({
	slug: "random_booster_iii",
	name: "Random Booster III",
	description:
		"Boosts 3 random horses' spawn rates by 2.5x for 20 minutes.",
	multiplier: 2.5,
	durationSeconds: 20 * 60,
	randomHorseCount: 3,
});

export const longBoosterI = createSpawnBooster({
	slug: "long_booster_i",
	name: "Long Booster I",
	description: "Boosts horse spawn rate by 1.25x for 15 minutes.",
	multiplier: 1.25,
	durationSeconds: 15 * 60,
});

export const longBoosterII = createSpawnBooster({
	slug: "long_booster_ii",
	name: "Long Booster II",
	description: "Boosts horse spawn rate by 1.25x for 30 minutes.",
	multiplier: 1.25,
	durationSeconds: 30 * 60,
});

export const longBoosterIII = createSpawnBooster({
	slug: "long_booster_iii",
	name: "Long Booster III",
	description: "Boosts horse spawn rate by 1.25x for 60 minutes.",
	multiplier: 1.25,
	durationSeconds: 60 * 60,
});

export const santaAmulet = new Item({
	slug: "santa_amulet",
	emojiName: "santa_amulet",
	stackingGroup: SPAWN_BOOSTER_STACKING_GROUP,
	name: "Santa Amulet",
	description:
		"Non-consumable. Boosts your horse spawn rate by 50% for 10 minutes. Has a 2-hour cooldown.",
	checkInputs: ["lastUse", "userId"],
	effectInputs: ["userId"],
	effectTargets: ["userEffects"],
	cooldown: 2 * 60 * 60,
	effectsDuration: 10 * 60,
	async check() {
		return { value: true };
	},
	async effects({ userId }, session) {
		if (typeof userId !== "string") {
			throw new TypeError(
				"A user ID is required to use the Santa Amulet.",
			);
		}

		await addSpawnEffects({
			scope: "user",
			id: userId,
			targets: ["all"],
			multiplier: 1.5,
			durationSeconds: 10 * 60,
			...(session && { session }),
		});
		return "Your horse spawn rate is boosted by 50% for 10 minutes.";
	},
	customizable: false,
	visibleProps: () => [],
	stackable: false,
	consumable: false,
});

type PresentReward =
	| { type: "horse"; slug: string; quantity: number }
	| { type: "item"; slug: string; quantity: number };

function randomHorseInValueRange(
	minimum: number,
	maximum: number,
	quantity: number,
): PresentReward {
	const candidates = Object.entries(HORSE_VALUES)
		.filter(
			([, horse]) =>
				horse.spawn !== false &&
				horse.value >= minimum &&
				horse.value <= maximum,
		)
		.map(([slug]) => slug);
	const slug = randItem(candidates);
	if (!slug) {
		throw new Error(
			`No horses exist in the value range ${minimum}-${maximum}.`,
		);
	}

	return { type: "horse", slug, quantity };
}

function randomPresentItem(slugs: string[]): PresentReward {
	const slug = randItem(slugs);
	if (!slug) {
		throw new Error(
			"Cannot choose a reward from an empty item list.",
		);
	}

	return { type: "item", slug, quantity: 1 };
}

async function grantPresentReward(
	userId: string,
	reward: PresentReward,
	session?: mongoose.ClientSession,
): Promise<string> {
	if (reward.type === "horse") {
		await UserHorses.findOneAndUpdate(
			{ userId },
			{ $inc: { [`horses.${reward.slug}`]: reward.quantity } },
			{
				upsert: true,
				setDefaultsOnInsert: true,
				...(session && { session }),
			},
		);
		return `🐎 ${reward.quantity}x ${horseName(reward.slug)}`;
	}

	await UserItems.findOneAndUpdate(
		{ userId },
		{
			$inc: {
				[`basicItems.${reward.slug}`]: reward.quantity,
			},
		},
		{
			upsert: true,
			setDefaultsOnInsert: true,
			...(session && { session }),
		},
	);
	return `${await getItemEmojiText(reward.slug)}${reward.quantity}x ${itemName(reward.slug)}`;
}

function createPresent(options: {
	slug: string;
	name: string;
	description: string;
	rollReward: () => PresentReward[];
}) {
	return new Item({
		slug: options.slug,
		emojiName: options.slug,
		name: options.name,
		description: options.description,
		checkInputs: ["userId"],
		effectInputs: ["userId"],
		effectTargets: ["horseInventory", "itemInventory"],
		async check() {
			return { value: true };
		},
		async effects({ userId }, session) {
			if (typeof userId !== "string") {
				throw new TypeError(
					"A user ID is required to open a present.",
				);
			}

			const descriptions = await Promise.all(
				options
					.rollReward()
					.map(async (reward) =>
						grantPresentReward(userId, reward, session),
					),
			);
			const emoji = await getItemEmojiText(options.slug);
			return `Inside the ${emoji}${options.name}, you received:\n${descriptions.join("\n")}`;
		},
		customizable: false,
		visibleProps: () => [],
		stackable: true,
		consumable: true,
	});
}

const smallBoosterSlugs = [
	smallBoosterI.config.slug,
	smallBoosterII.config.slug,
	smallBoosterIII.config.slug,
];
const mediumBoosterSlugs = [
	mediumBoosterI.config.slug,
	mediumBoosterII.config.slug,
	mediumBoosterIII.config.slug,
];

function randomSmallBoosterOrSock(): PresentReward {
	if (randInt(0, 1) === 0) {
		const slug = randItem(smallBoosterSlugs);
		if (!slug) {
			throw new Error("No small booster is available.");
		}

		return { type: "item", slug, quantity: 1 };
	}

	return {
		type: "item",
		slug: oldChristmasySock.config.slug,
		quantity: 1,
	};
}

export const commonPresent = createPresent({
	slug: "common_present",
	name: "Common Present",
	description: "Open it to find a random common reward.",
	rollReward() {
		return [
			randomHorseInValueRange(25, 50, 3),
			randomSmallBoosterOrSock(),
		];
	},
});

export const rarePresent = createPresent({
	slug: "rare_present",
	name: "Rare Present",
	description: "Open it to find a random rare reward.",
	rollReward() {
		return [
			randomHorseInValueRange(75, 125, 3),
			randomHorseInValueRange(175, 200, 1),
			randomPresentItem(mediumBoosterSlugs),
			randomSmallBoosterOrSock(),
		];
	},
});

export const legendaryPresent = createPresent({
	slug: "legendary_present",
	name: "Legendary Present",
	description: "Open it to find a Trojan Horse or Santa Amulet.",
	rollReward() {
		if (randInt(0, 1) === 0) {
			if (!HORSE_VALUES.trojan_horse) {
				throw new Error(
					"The Trojan Horse is not registered.",
				);
			}

			return [
				{
					type: "horse",
					slug: "trojan_horse",
					quantity: 1,
				},
			];
		}

		return [randomPresentItem([santaAmulet.config.slug])];
	},
});

export const allItems = {
	testItem,
	gift,
	oldChristmasySock,
	smallBoosterI,
	smallBoosterII,
	smallBoosterIII,
	mediumBoosterI,
	mediumBoosterII,
	mediumBoosterIII,
	largeBoosterI,
	largeBoosterII,
	largeBoosterIII,
	serverBooster,
	randomBoosterI,
	randomBoosterII,
	randomBoosterIII,
	longBoosterI,
	longBoosterII,
	longBoosterIII,
	santaAmulet,
	commonPresent,
	rarePresent,
	legendaryPresent,
};

export const itemName = (slug: string): string =>
	Object.entries(allItems).find(
		([, { config }]) => config.slug === slug,
	)?.[1].config.name ?? slug;

export async function getItemEmoji(
	slug: string,
): Promise<ApplicationEmoji | undefined> {
	const emojiName = Object.entries(allItems).find(
		([, { config }]) => config.slug === slug,
	)?.[1].config.emojiName;
	return emojiName ? getEmoji(emojiName) : undefined;
}

export async function getItemEmojiText(
	slug: string,
): Promise<string> {
	const emoji = await getItemEmoji(slug);
	return emoji ? `${emoji.toString()} ` : "";
}
