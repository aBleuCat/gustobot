import mongoose from "mongoose";

export type IRule = {
	ruleId: string;
	watchUser: string;
	targetUser: string;
	channel: string;
	addRole: string;
	restoreRole: string;
	durationMs: number;
} & mongoose.Document;
export type IActionResponse = {
	trigger: string;
	response: string;
} & mongoose.Document;
export type IAdvice = {
	content: string;
	authorId: string;
} & mongoose.Document;
export type IAdviceBan = {
	userId: string;
} & mongoose.Document;
export type ITimeout = {
	guildId: string;
	targetUser: string;
	addRole: string;
	restoreRole: string;
	revertAt: number;
} & mongoose.Document;
export type IModChannel = {
	guildId: string;
	channelId: string;
} & mongoose.Document;
export type IMutedChannel = {
	channelId: string;
} & mongoose.Document;
export type ILolStats = {
	id: string;
	allTime: number;
	weekly: number;
	daily: number;
	lastTimestamp: number;
	lastDay: string;
	lastWeek: number;
} & mongoose.Document;
export type IHorseConfig = {
	guildId: string;
	enabled: boolean;
	channelId: string;
} & mongoose.Document;
export type IUserHorses = {
	userId: string;
	lastGamble: number;
	horseCoins: number;
	horses: Map<string, number>;
	lastHorse?: string;
	lastBeg?: Date;
	begStreak?: number;
	gamblingStreak: number;
} & mongoose.Document;
const horsesSpawnPingSetting = {
	Always: "always",
	Rare: "rare",
	VeryRare: "very_rare",
	Never: "never",
} as const;
export type HorsesSpawnPingSetting =
	(typeof horsesSpawnPingSetting)[keyof typeof horsesSpawnPingSetting];
export type ISettings = {
	userId: string;
	horsesOptIn: boolean;
	horsesSpawnPing: HorsesSpawnPingSetting;
	questsAutoclaim: boolean;
	autoRelease: boolean;
};
export type IMessageCache = {
	userId: string;
	guildId: string;
	lastMessageTime: number;
	recentMessages: string[];
} & mongoose.Document;
export type ITimesSaidCache = {
	cacheKey: string;
	countsByDay: Map<string, number>;
	channelCursors: Map<string, string>;
} & mongoose.Document;
export type IPingResponse = {
	message: string;
	weight: number;
	trigger: {
		// eslint-disable-next-line @typescript-eslint/no-restricted-types
		type: "contains" | "author" | "exact" | null;
		// eslint-disable-next-line @typescript-eslint/no-restricted-types
		text: string | null;
	};
} & mongoose.Document;
export type IOrbitalScript = {
	name: string;
	code: string;
} & mongoose.Document;
export type ITrainedHorsesProps = {
	ownerId: string;
	name: string;
	normalizedName?: string;
	breed: string;
	speedModifier: number; // The modifier on the breed's base speed that yeilds speed. It's here for easier balancing.
	speed: number;
	xp: number;
};
export type ITrainedHorses = ITrainedHorsesProps & mongoose.Document;

export type IGamblingUserStats = {
	totalGambles: number;
	wins: number;
	losses: number;
	highestWin: number;
	highestLoss: number;
	highestGamblingStreak: number;
	totalDollarsGambled: number;
	totalDollarsWon: number;
	totalDollarsLost: number;
	totalCoinsGambled: number;
	totalCoinsWon: number;
	totalCoinsLost: number;
};
export type ISpawnUserStats = {
	totalSpawns: number;
	totalSpawnsValue: number;
	highestValueSpawn: number;
	messagesCounted: number;
};
export type ICatchUserStats = {
	totalCatches: number;
	totalCatchValue: number;
	highestCatchValue: number;
};
export type IBegUserStats = {
	begs: number;
};
export type IDonationUserStats = {
	totalGiven: number;
	totalRecieved: number;
	highestGiven: number;
	highestRecieved: number;
	horsesGiven: number;
	horsesRecieved: number;
	totalHorseValueGiven: number;
	totalHorseValueRecieved: number;
};
export type ILeaderboardUserStats = {
	// eslint-disable-next-line @typescript-eslint/no-restricted-types
	highestPosition: number | null;
};
export type IRacesUserStats = {
	racesParticipated: number;
	racesWon: number;
	racesLost: number;
};
export type ITradeUserStats = {
	tradesCompleted: number;
	totalDollarsGiven: number;
	totalDollarsRecieved: number;
	totalCoinsGiven: number;
	totalCoinsRecieved: number;
};
export type ITimeframeStats = {
	gambling: IGamblingUserStats;
	spawns: ISpawnUserStats;
	catches: ICatchUserStats;
	begs: IBegUserStats;
	donations: IDonationUserStats;
	races: IRacesUserStats;
	leaderboard: ILeaderboardUserStats;
	trades: ITradeUserStats;
	nextRefresh: Date;
	readonly nextRefreshTemporal: Temporal.Instant;
};
export type IUserStats = {
	userId: string;
	daily: ITimeframeStats;
	weekly: ITimeframeStats;
	allTime: Omit<
		ITimeframeStats,
		"nextRefresh" | "nextRefreshTemporal"
	>;
};
export type IDailyStatsArchive = {
	day: string;
	stats: Omit<
		ITimeframeStats,
		"nextRefresh" | "nextRefreshTemporal"
	>;
};
export type ITimeframeQuests = {
	claimed: string[];
	unclaimed: string[];
	nextRefresh: Date;
	readonly nextRefreshTemporal: Temporal.Instant;
	rerollsUsed: number;
	questStreak: number;
};
export type IUserQuests = {
	userId: string;
	daily: ITimeframeQuests;
	weekly: ITimeframeQuests;
};
export type ICatchRiddles = {
	riddle: string;
	answer: RegExp;
	highestRarity: number;
	lowestRarity: number;
	weight: number;
} & mongoose.Document;
export const effectCategory = {
	Spawns: "spawns",
	Gambling: "gambling",
	Training: "training",
	Ritual: "ritual",
	Buying: "buying",
	Selling: "selling",
	Description: "description",
} as const;
export type EffectCategory =
	(typeof effectCategory)[keyof typeof effectCategory];
export type IEffectProps = {
	category: EffectCategory;
	type: string;
	value: number | string;
	startTime?: Date;
	readonly startTimeTemporal: Temporal.Instant;
	endTime: Date;
	readonly endTimeTemporal: Temporal.Instant;
};
export type IEffect = IEffectProps & mongoose.Document;
export type IUserEffects = {
	userId: string;
	effects: IEffect[];
} & mongoose.Document;
export type IServerEffects = {
	guildId: string;
	effects: IEffect[];
} & mongoose.Document;
export type IGlobalEffects = IEffect;
export type IItemCounters = {
	name: string;
	seq: number;
} & mongoose.Document;
const itemCountersSchema = new mongoose.Schema<IItemCounters>({
	name: { type: String, required: true, unique: true, index: true },
	seq: { type: Number, required: true, default: 0 },
});
// eslint-disable-next-line @typescript-eslint/naming-convention
export const ItemCounter = mongoose.model<IItemCounters>(
	"itemCounters",
	itemCountersSchema,
);

export async function nextCustomItemIds(
	count: number,
	session?: mongoose.ClientSession,
): Promise<number[]> {
	if (!Number.isSafeInteger(count) || count < 1) {
		throw new RangeError(
			"Custom item ID count must be a positive integer.",
		);
	}

	const counter = await ItemCounter.findOneAndUpdate(
		{ name: "customizableItemId" },
		{ $inc: { seq: count } },
		{
			new: true,
			upsert: true,
			...(session && { session }),
		},
	);
	if (!counter || !Number.isSafeInteger(counter.seq)) {
		throw new Error("Failed to allocate customizable item IDs.");
	}

	const firstId = counter.seq - count + 1;
	if (!Number.isSafeInteger(firstId)) {
		throw new RangeError(
			"Custom item ID sequence exceeded safe integers.",
		);
	}

	return Array.from(
		{ length: count },
		(_, index) => firstId + index,
	);
}

export async function nextCustomItemId(
	session?: mongoose.ClientSession,
): Promise<number> {
	const [id] = await nextCustomItemIds(1, session);
	if (id === undefined) {
		throw new Error("Failed to allocate a customizable item ID.");
	}

	return id;
}

export type ICustomizableItems = {
	name: string;
	customId: number;
	origin?: string;
	originTime: Date;
	lastUsed?: Date;
	data: Map<string, number>;
} & mongoose.Document;
export type IUserItems = {
	userId: string;
	basicItems: Map<string, number>;
	basicItemLastUsed: Map<string, Date>;
	customizableItems: ICustomizableItems[];
} & mongoose.Document;

const isEffectValue = (value: unknown): value is number | string =>
	typeof value === "string" ||
	(typeof value === "number" && Number.isFinite(value));
const isEffectCategory = (input: unknown): input is EffectCategory =>
	(Object.values(effectCategory) as unknown[]).includes(input);
export function isEffect(input: unknown): input is IEffectProps {
	if (typeof input !== "object" || input === null) {
		return false;
	}

	const record = input as Record<string, unknown>;

	return !(
		!isEffectCategory(record.category) ||
		typeof record.type !== "string" ||
		!isEffectValue(record.value) ||
		(record.startTime !== undefined &&
			record.startTime instanceof Date) ||
		record.endTime instanceof Date
	);
}

export const isEffectLikeArray = (
	input: unknown,
): input is IEffectProps[] =>
	Array.isArray(input) && input.every((item) => isEffect(item));

const ruleSchema = new mongoose.Schema<IRule>({
	ruleId: String,
	watchUser: String,
	targetUser: String,
	channel: String,
	addRole: String,
	restoreRole: String,
	durationMs: Number,
});
/* eslint-disable unicorn/no-top-level-side-effects -- shut up */
ruleSchema.index({ watchUser: 1 });
ruleSchema.index({ channel: 1 });
ruleSchema.index({ watchUser: 1, channel: 1 });
/* eslint-enable unicorn/no-top-level-side-effects */
// eslint-disable-next-line @typescript-eslint/naming-convention
export const Rule = mongoose.model<IRule>("Rule", ruleSchema);
// eslint-disable-next-line @typescript-eslint/naming-convention
export const ActionResponse = mongoose.model(
	"ActionResponse",
	new mongoose.Schema<IActionResponse>({
		trigger: String,
		response: String,
	}),
);
// eslint-disable-next-line @typescript-eslint/naming-convention
export const Advice = mongoose.model(
	"Advice",
	new mongoose.Schema<IAdvice>({
		content: String,
		authorId: String,
	}),
);
// eslint-disable-next-line @typescript-eslint/naming-convention
export const AdviceBan = mongoose.model(
	"AdviceBan",
	new mongoose.Schema<IAdviceBan>({
		userId: String,
	}),
);
const timeoutSchema = new mongoose.Schema<ITimeout>({
	guildId: String,
	targetUser: String,
	addRole: String,
	restoreRole: String,
	revertAt: Number,
});
// eslint-disable-next-line unicorn/no-top-level-side-effects
timeoutSchema.index({ revertAt: 1 });
// eslint-disable-next-line @typescript-eslint/naming-convention
export const Timeout = mongoose.model("Timeout", timeoutSchema);

const modChannelSchema = new mongoose.Schema<IModChannel>({
	guildId: String,
	channelId: String,
});
// eslint-disable-next-line unicorn/no-top-level-side-effects
modChannelSchema.index({ guildId: 1 });
// eslint-disable-next-line @typescript-eslint/naming-convention
export const ModChannel = mongoose.model(
	"ModChannel",
	modChannelSchema,
);

// eslint-disable-next-line @typescript-eslint/naming-convention
export const MutedChannel = mongoose.model(
	"MutedChannel",
	new mongoose.Schema<IMutedChannel>({
		channelId: String,
	}),
);

// eslint-disable-next-line @typescript-eslint/naming-convention
export const LolStats = mongoose.model(
	"LolStats",
	new mongoose.Schema<ILolStats>({
		id: { type: String, default: "global_stats" },
		allTime: { type: Number, default: 0 },
		weekly: { type: Number, default: 0 },
		daily: { type: Number, default: 0 },
		lastTimestamp: { type: Number, default: 0 },
		lastDay: { type: String, default: "" },
		lastWeek: { type: Number, default: 0 },
	}),
);

// eslint-disable-next-line @typescript-eslint/naming-convention
export const HorseConfig = mongoose.model(
	"HorseConfig",
	new mongoose.Schema<IHorseConfig>({
		guildId: String,
		enabled: Boolean,
		channelId: String,
	}),
);

const userHorsesSchema = new mongoose.Schema<IUserHorses>({
	userId: { type: String, required: true, unique: true },
	lastGamble: { type: Number, default: 0 },
	horseCoins: {
		type: Number,
		default: 0,
		min: -9_007_199_254_740_991,
		max: 9_007_199_254_740_991,
	},
	horses: { type: Map, of: Number, default: {} },
	lastHorse: { type: String, default: undefined },
	lastBeg: { type: Date },
	begStreak: { type: Number, default: 0 },
	gamblingStreak: { type: Number, default: 0, min: 0 },
});
// eslint-disable-next-line @typescript-eslint/naming-convention
export const UserHorses = mongoose.model(
	"UserHorses",
	userHorsesSchema,
);

const settingsSchema = new mongoose.Schema<ISettings>({
	userId: { type: String, required: true, unique: true },
	horsesOptIn: { type: Boolean, default: true },
	horsesSpawnPing: {
		type: String,
		enum: Object.values(horsesSpawnPingSetting),
		default: horsesSpawnPingSetting.Never,
	},
	questsAutoclaim: { type: Boolean, default: true },
	autoRelease: { type: Boolean, default: true },
});
// eslint-disable-next-line @typescript-eslint/naming-convention
export const Settings = mongoose.model("Settings", settingsSchema);

// eslint-disable-next-line @typescript-eslint/naming-convention
export const MessageCache = mongoose.model(
	"MessageCache",
	new mongoose.Schema<IMessageCache>({
		userId: String,
		guildId: String,
		lastMessageTime: { type: Number, default: 0 },
		recentMessages: { type: [String], default: [] },
	}),
);

const timesSaidCacheSchema = new mongoose.Schema<ITimesSaidCache>(
	{
		cacheKey: { type: String, required: true, unique: true },
		countsByDay: {
			type: Map,
			of: Number,
			default: () => new Map(),
		},
		channelCursors: {
			type: Map,
			of: String,
			default: () => new Map(),
		},
	},
	{ timestamps: true },
);
// eslint-disable-next-line @typescript-eslint/naming-convention
export const TimesSaidCache = mongoose.model(
	"TimesSaidCache",
	timesSaidCacheSchema,
);

// eslint-disable-next-line @typescript-eslint/naming-convention
export const PingResponse = mongoose.model(
	"PingResponse",
	new mongoose.Schema<IPingResponse>({
		message: { type: String, required: true },
		weight: { type: Number, required: true, default: 1, min: 0 },
		trigger: {
			type: {
				type: String,
				enum: ["contains", "author", "exact"],
				default: null,
			},
			text: { type: String, default: null },
		},
	}),
);

// eslint-disable-next-line @typescript-eslint/naming-convention
export const OrbitalScript = mongoose.model(
	"OrbitalScript",
	new mongoose.Schema<IOrbitalScript>({
		name: { type: String, default: "global", unique: true },
		code: { type: String, default: "" },
	}),
);

const trainedHorsesSchema = new mongoose.Schema<ITrainedHorses>({
	ownerId: String,
	name: String,
	normalizedName: String,
	breed: String,
	speed: Number,
	speedModifier: Number,
	xp: { type: Number, default: 0 },
});
// eslint-disable-next-line unicorn/no-top-level-side-effects
trainedHorsesSchema.index({ ownerId: 1 });
// eslint-disable-next-line unicorn/no-top-level-side-effects
trainedHorsesSchema.index(
	{ ownerId: 1, normalizedName: 1 },
	{ unique: true, sparse: true },
);
// eslint-disable-next-line unicorn/no-top-level-side-effects
trainedHorsesSchema.pre("validate", function () {
	if (typeof this.name === "string") {
		this.normalizedName = this.name.trim().toLocaleLowerCase();
	}
});
// eslint-disable-next-line @typescript-eslint/naming-convention
export const TrainedHorses = mongoose.model(
	"TrainedHorses",
	trainedHorsesSchema,
);

const gamblingStatsSubSchema =
	new mongoose.Schema<IGamblingUserStats>(
		{
			totalGambles: { type: Number, default: 0, min: 0 },
			wins: { type: Number, default: 0, min: 0 },
			losses: { type: Number, default: 0, min: 0 },
			highestWin: { type: Number, default: 0, min: 0 },
			highestLoss: { type: Number, default: 0, max: 0 },
			highestGamblingStreak: {
				type: Number,
				default: 0,
				min: 0,
			},
			totalDollarsGambled: { type: Number, default: 0, min: 0 },
			totalDollarsWon: { type: Number, default: 0, min: 0 },
			totalDollarsLost: { type: Number, default: 0, max: 0 },
			totalCoinsGambled: { type: Number, default: 0, min: 0 },
			totalCoinsWon: { type: Number, default: 0, min: 0 },
			totalCoinsLost: { type: Number, default: 0, max: 0 },
		},
		{ _id: false },
	);

const spawnStatsSubSchema = new mongoose.Schema<ISpawnUserStats>(
	{
		totalSpawns: { type: Number, default: 0, min: 0 },
		totalSpawnsValue: { type: Number, default: 0, min: 0 },
		highestValueSpawn: { type: Number, default: 0, min: 0 },
		messagesCounted: { type: Number, default: 0, min: 0 },
	},
	{ _id: false },
);

const catchStatsSubSchema = new mongoose.Schema<ICatchUserStats>(
	{
		totalCatches: { type: Number, default: 0, min: 0 },
		totalCatchValue: { type: Number, default: 0, min: 0 },
		highestCatchValue: { type: Number, default: 0, min: 0 },
	},
	{ _id: false },
);

const begStatsSubSchema = new mongoose.Schema<IBegUserStats>(
	{
		begs: { type: Number, default: 0, min: 0 },
	},
	{ _id: false },
);

const donationStatsSubSchema =
	new mongoose.Schema<IDonationUserStats>(
		{
			totalGiven: { type: Number, default: 0, min: 0 },
			totalRecieved: { type: Number, default: 0, min: 0 },
			highestGiven: { type: Number, default: 0, min: 0 },
			highestRecieved: { type: Number, default: 0, min: 0 },
			horsesGiven: { type: Number, default: 0, min: 0 },
			horsesRecieved: { type: Number, default: 0, min: 0 },
			totalHorseValueGiven: {
				type: Number,
				default: 0,
				min: 0,
			},
			totalHorseValueRecieved: {
				type: Number,
				default: 0,
				min: 0,
			},
		},
		{ _id: false },
	);

const leaderboardStatsSubSchema =
	new mongoose.Schema<ILeaderboardUserStats>(
		{
			highestPosition: {
				type: Number,
				default: null,
				validate: {
					validator(value: unknown) {
						return value === null || value === undefined
							? true
							: typeof value === "number" && value >= 1;
					},
					message:
						"highestPosition must be a number greater than or equal to 1, or null.",
				},
			},
		},
		{ _id: false },
	);

const racesStatsSubSchema = new mongoose.Schema<IRacesUserStats>(
	{
		racesParticipated: { type: Number, default: 0, min: 0 },
		racesWon: { type: Number, default: 0, min: 0 },
		racesLost: { type: Number, default: 0, min: 0 },
	},
	{ _id: false },
);

const tradeStatsSubSchema = new mongoose.Schema<ITradeUserStats>(
	{
		tradesCompleted: { type: Number, default: 0, min: 0 },
		totalDollarsGiven: { type: Number, default: 0, min: 0 },
		totalDollarsRecieved: { type: Number, default: 0, min: 0 },
		totalCoinsGiven: { type: Number, default: 0, min: 0 },
		totalCoinsRecieved: { type: Number, default: 0, min: 0 },
	},
	{ _id: false },
);

const timeframeSubSchema = new mongoose.Schema<ITimeframeStats>(
	{
		gambling: {
			type: gamblingStatsSubSchema,
			default: () => ({}),
		},
		spawns: { type: spawnStatsSubSchema, default: () => ({}) },
		catches: { type: catchStatsSubSchema, default: () => ({}) },
		begs: { type: begStatsSubSchema, default: () => ({}) },
		donations: {
			type: donationStatsSubSchema,
			default: () => ({}),
		},
		leaderboard: {
			type: leaderboardStatsSubSchema,
			default: () => ({}),
		},
		races: { type: racesStatsSubSchema, default: () => ({}) },
		trades: { type: tradeStatsSubSchema, default: () => ({}) },
		nextRefresh: { type: Date, required: true },
	},
	{ _id: false },
);
// eslint-disable-next-line unicorn/no-top-level-side-effects
timeframeSubSchema.virtual("nextRefreshTemporal").get(function (
	this: ITimeframeStats,
) {
	return Temporal.Instant.fromEpochMilliseconds(
		this.nextRefresh.getTime(),
	);
});

const allTimeSubSchema = new mongoose.Schema<
	Omit<ITimeframeStats, "nextRefresh" | "nextRefreshTemporal">
>(
	{
		gambling: {
			type: gamblingStatsSubSchema,
			default: () => ({}),
		},
		spawns: { type: spawnStatsSubSchema, default: () => ({}) },
		catches: { type: catchStatsSubSchema, default: () => ({}) },
		begs: { type: begStatsSubSchema, default: () => ({}) },
		donations: {
			type: donationStatsSubSchema,
			default: () => ({}),
		},
		leaderboard: {
			type: leaderboardStatsSubSchema,
			default: () => ({}),
		},
		races: { type: racesStatsSubSchema, default: () => ({}) },
		trades: { type: tradeStatsSubSchema, default: () => ({}) },
	},
	{ _id: false },
);

const userStatsSchema = new mongoose.Schema<IUserStats>({
	userId: { type: String, required: true, unique: true },
	daily: { type: timeframeSubSchema, default: () => ({}) },
	weekly: { type: timeframeSubSchema, default: () => ({}) },
	allTime: { type: allTimeSubSchema, default: () => ({}) },
});

// eslint-disable-next-line @typescript-eslint/naming-convention
export const UserStats = mongoose.model("UserStats", userStatsSchema);

const dailyStatsArchiveSchema =
	new mongoose.Schema<IDailyStatsArchive>({
		day: { type: String, required: true, unique: true },
		stats: {
			type: allTimeSubSchema,
			required: true,
			default: () => ({}),
		},
	});
// eslint-disable-next-line @typescript-eslint/naming-convention
export const DailyStatsArchive = mongoose.model(
	"DailyStatsArchive",
	dailyStatsArchiveSchema,
);

const timeframeQuestsSchema = new mongoose.Schema<ITimeframeQuests>(
	{
		claimed: { type: [String], default: [] },
		unclaimed: { type: [String], default: [] },
		nextRefresh: { type: Date, required: true },
		rerollsUsed: { type: Number, default: 0, min: 0 },
		questStreak: { type: Number, default: 0, min: 0 },
	},
	{ _id: false },
);
// eslint-disable-next-line unicorn/no-top-level-side-effects
timeframeQuestsSchema.virtual("nextRefreshTemporal").get(function (
	this: ITimeframeQuests,
) {
	return Temporal.Instant.fromEpochMilliseconds(
		this.nextRefresh.getTime(),
	);
});

const userQuestsSchema = new mongoose.Schema<IUserQuests>({
	userId: { type: String, required: true, unique: true },
	daily: { type: timeframeQuestsSchema, default: () => ({}) },
	weekly: { type: timeframeQuestsSchema, default: () => ({}) },
});

// eslint-disable-next-line @typescript-eslint/naming-convention
export const UserQuests = mongoose.model(
	"UserQuests",
	userQuestsSchema,
);

const catchRiddlesSchema = new mongoose.Schema<ICatchRiddles>({
	riddle: { type: String, required: true },
	answer: {
		type: mongoose.Schema.Types.Mixed,
		required: true,
		validate: {
			validator: (v: unknown) => v instanceof RegExp,
			message: "Must be a valid RegExp instance!",
		},
	},
	highestRarity: { type: Number, required: true },
	lowestRarity: { type: Number, required: true },
	weight: { type: Number, default: 1, min: 0 },
});

// eslint-disable-next-line @typescript-eslint/naming-convention
export const CatchRiddles = mongoose.model(
	"CatchRiddles",
	catchRiddlesSchema,
);

const effectSubschema = new mongoose.Schema<IEffect>(
	{
		category: {
			type: String,
			enum: effectCategory,
			required: true,
			index: true,
		},
		type: {
			type: String,
			required: true,
		},
		value: {
			type: mongoose.Schema.Types.Mixed,
			required: true,
			validate: {
				validator: (value: unknown) =>
					typeof value === "string" ||
					(typeof value === "number" &&
						Number.isFinite(value)),
				message: "value must be a finite number or a string",
			},
		},
		startTime: Date,
		endTime: { type: Date, required: true },
	},
	{ id: false },
);
/* eslint-disable unicorn/no-top-level-side-effects -- makes sense here */
effectSubschema.virtual("startTimeTemporal").get(function (
	this: IEffect,
) {
	if (this.startTime) {
		return Temporal.Instant.fromEpochMilliseconds(
			this.startTime.getTime(),
		);
	}

	return undefined;
});
effectSubschema.virtual("endTimeTemporal").get(function (
	this: IEffect,
) {
	return Temporal.Instant.fromEpochMilliseconds(
		this.endTime.getTime(),
	);
});
/* eslint-enable unicorn/no-top-level-side-effects */

const globalEffectsSchema = new mongoose.Schema<IGlobalEffects>(
	effectSubschema.obj,
	{
		id: true,
	},
);
/* eslint-disable unicorn/no-top-level-side-effects -- makes sense here */
globalEffectsSchema.virtual("startTimeTemporal").get(function (
	this: IGlobalEffects,
) {
	if (this.startTime) {
		return Temporal.Instant.fromEpochMilliseconds(
			this.startTime.getTime(),
		);
	}

	return undefined;
});
globalEffectsSchema.virtual("endTimeTemporal").get(function (
	this: IGlobalEffects,
) {
	return Temporal.Instant.fromEpochMilliseconds(
		this.endTime.getTime(),
	);
});
/* eslint-enable unicorn/no-top-level-side-effects */
// eslint-disable-next-line @typescript-eslint/naming-convention
export const GlobalEffects = mongoose.model(
	"GlobalEffects",
	globalEffectsSchema,
);

const userEffectsSchema = new mongoose.Schema<IUserEffects>({
	userId: {
		type: String,
		required: true,
		index: true,
		unique: true,
	},
	effects: { required: true, type: [effectSubschema], default: [] },
});
// eslint-disable-next-line @typescript-eslint/naming-convention
export const UserEffects = mongoose.model(
	"UserEffects",
	userEffectsSchema,
);

const serverEffectsSchema = new mongoose.Schema<IServerEffects>({
	guildId: {
		type: String,
		required: true,
		index: true,
		unique: true,
	},
	effects: { required: true, type: [effectSubschema], default: [] },
});
// eslint-disable-next-line @typescript-eslint/naming-convention
export const ServerEffects = mongoose.model(
	"ServerEffects",
	serverEffectsSchema,
);

const customizableItemSchema =
	new mongoose.Schema<ICustomizableItems>({
		name: { type: String, required: true },
		customId: { type: Number, required: true },
		origin: { type: String, required: false },
		originTime: {
			type: Date,
			required: true,
			default(this: ICustomizableItems) {
				return this._id.getTimestamp();
			},
		},
		lastUsed: { type: Date, required: false },
		data: {
			type: Map,
			of: Number,
			required: true,
			default: () => new Map<string, number>(),
		},
	});
const userItemsSchema = new mongoose.Schema<IUserItems>({
	userId: {
		type: String,
		required: true,
		unique: true,
		index: true,
	},
	basicItems: {
		type: Map,
		of: Number,
		required: true,
		default: () => new Map<string, number>(),
	},
	basicItemLastUsed: {
		type: Map,
		of: Date,
		required: true,
		default: () => new Map<string, Date>(),
	},
	customizableItems: {
		type: [customizableItemSchema],
		required: true,
		default: [],
	},
});

// eslint-disable-next-line @typescript-eslint/naming-convention
export const UserItems = mongoose.model<IUserItems>(
	"UserItems",
	userItemsSchema,
);

export async function backfillCustomItemIds(): Promise<void> {
	const inventories = UserItems.find({
		customizableItems: {
			$elemMatch: { customId: { $exists: false } },
		},
	}).cursor();

	for await (const inventory of inventories) {
		const missingIds = inventory.customizableItems.filter(
			(item) => !Number.isSafeInteger(item.customId),
		);
		if (missingIds.length === 0) continue;

		const ids = await nextCustomItemIds(missingIds.length);
		await Promise.all(
			missingIds.map(async (item, index) => {
				const customId = ids[index];
				if (customId === undefined) {
					throw new Error(
						"Failed to allocate a customizable item ID during backfill.",
					);
				}

				await UserItems.updateOne(
					{
						_id: inventory._id,
						customizableItems: {
							$elemMatch: {
								_id: item._id,
								customId: { $exists: false },
							},
						},
					},
					{
						$set: {
							"customizableItems.$.customId": customId,
						},
					},
				);
			}),
		);
	}
}

// Ensure indexes are created in MongoDB
/* yeah no we dont need this
try {
	await Promise.all([
		Rule.collection.createIndex({ watchUser: 1 }),
		Rule.collection.createIndex({ channel: 1 }),
		Rule.collection.createIndex({ watchUser: 1, channel: 1 }),
		Timeout.collection.createIndex({ revertAt: 1 }),
		ModChannel.collection.createIndex({ guildId: 1 }),
		UserHorses.collection.createIndex({ userId: 1 }),
		TrainedHorses.collection.createIndex({ ownerId: 1 }),
	]);
} catch (error: unknown) {
	console.error("Index creation error:", error);
} */
