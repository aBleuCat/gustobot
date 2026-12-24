import mongoose from "mongoose";
import { discordTimestamp } from "../lib/helpers/time-helpers.js";
import { UserEffects, UserHorses, UserItems } from "../lib/models.js";
import { immutConfig } from "../lib/config.js";
import { horseName } from "../lib/helpers/horse-funcs.js";

export type ItemCheckInput = "lastUse" | "userId" | "customData";
export type ItemEffectInput = "lastUse" | "userId" | "customData";
type ItemEffectTarget =
	| "itemInventory"
	| "horseInventory"
	| "userEffects"
	| "globalEffects"
	| "serverEffects";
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
			customDataKeyName: (key: string) => string;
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
			consumable: boolean;
			stackable: boolean;
			customizable: boolean;
		},
	) {
		const {
			consumable,
			customizable,
			cooldown,
			stackable,
			checkInputs,
			effectsDuration,
		} = config;
		if (!consumable && !checkInputs.includes("lastUse")) {
			throw new Error(
				"If the item is not consumed on use, one of the check targets must be lastUse",
			);
		}

		if (!consumable && !customizable) {
			throw new Error(
				"If the item is not consumed on use, it must be customizable",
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
		const { consumable, cooldown, stackable, slug, check } =
			this.config;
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

			const hasItemEffects = effects?.some(
				(effect) =>
					effect.category === "description" &&
					effect.type === "item_effect" &&
					effect.value === slug,
			);
			if (hasItemEffects) {
				return {
					value: false,
					reasonSlug: "stacking",
					reason: "You cannot stack the effects of multiple of these.\nTry to use this when the effects of the previous one expires.",
				};
			}
		}

		return check(data, session);
	}

	public async applyEffects(
		data: Record<EffectInputs[number], unknown>,
		session?: mongoose.ClientSession,
	): Promise<string> {
		const { effects, stackable, slug, effectsDuration } =
			this.config;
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
						value: slug,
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
		const effectsDuration = 10 * (immutConfig.MINUTE_MS / 1000);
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
	consumable: true,
	stackable: true,
	customizable: true,
	checkInputs: [],
	effectInputs: ["userId", "customData"],
	effectTargets: ["horseInventory", "itemInventory"],
	visibleProps: () => [],
	customDataKeyName(key) {
		const [category, ...slugParts] = key.split("_");
		const slug = slugParts.join("_");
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
		const items: Array<[string, number]> = [];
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

			if (key.startsWith("horse_") && key.length > 6) {
				horses.push([key.slice(6), value]);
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
			"Inside the gift, you find:\n" +
			[
				...horses.map(
					([key, value]) => `${value}x ${horseName(key)}`,
				),
				...items.map(
					([key, value]) => `${value}x ${itemName(key)}`,
				),
			].join("\n")
		);
	},
});

export const allItems = { testItem, gift };

export const itemName = (slug: string): string =>
	Object.entries(allItems).find(
		([, { config }]) => config.slug === slug,
	)?.[1].config.name ?? slug;
