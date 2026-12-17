import { Buffer } from "node:buffer";
import {
	AttachmentBuilder,
	ChannelType,
	MessageFlags,
	PermissionFlagsBits,
	type ChatInputCommandInteraction,
	type GuildMember,
	type GuildTextBasedChannel,
	type Message,
	SlashCommandSubcommandBuilder,
} from "discord.js";
import { isGuildTextBased } from "../../type-utils.js";
import {
	TimesSaidCache,
	type ITimesSaidCache,
} from "../../lib/models.js";

let isGraphRunning = false;

type QuickChartInstance = {
	setWidth(width: number): QuickChartInstance;
	setHeight(height: number): QuickChartInstance;
	setBackgroundColor(color: string): QuickChartInstance;
	setVersion(version: string): QuickChartInstance;
	setConfig(config: Record<string, unknown>): QuickChartInstance;
	toBinary(): Promise<Uint8Array>;
};

type QuickChartConstructor = new () => QuickChartInstance;
type ProgressUpdate = {
	channelIndex: number;
	channelCount: number;
	channelName: string;
	messageCount: number;
	shouldForce: boolean;
};
type ScanContext = {
	channels: GuildTextBasedChannel[];
	userId: string | undefined;
	searchString: string;
	countsByDay: Map<string, number>;
	channelCursors: Map<string, string>;
	onProgress?: (update: ProgressUpdate) => Promise<void>;
};

type ChannelScanResult = {
	messageCount: number;
	cursor?: string;
};

function isQuickChartConstructor(
	value: unknown,
): value is QuickChartConstructor {
	return typeof value === "function";
}

function getReadableChannels(
	channels: GuildTextBasedChannel[],
	botMember: GuildMember,
) {
	const readableChannels: GuildTextBasedChannel[] = [];
	let skippedChannels = 0;
	for (const channel of channels) {
		const permissions = channel.permissionsFor(botMember);
		if (
			permissions?.has([
				PermissionFlagsBits.ViewChannel,
				PermissionFlagsBits.ReadMessageHistory,
			])
		) {
			readableChannels.push(channel);
		} else {
			skippedChannels++;
		}
	}

	return { readableChannels, skippedChannels };
}

function countOccurrences(content: string, searchString: string) {
	let count = 0;
	let index = 0;
	while ((index = content.indexOf(searchString, index)) !== -1) {
		count++;
		index += searchString.length;
	}

	return count;
}

async function scanChannel(
	channel: GuildTextBasedChannel,
	context: ScanContext,
): Promise<ChannelScanResult> {
	const previousCursor = context.channelCursors.get(channel.id);
	let before: string | undefined;
	let messageCount = 0;
	let newestCursor = previousCursor;

	while (true) {
		// eslint-disable-next-line no-await-in-loop -- Fetch sequential pages to respect Discord pagination and rate limits.
		const messages = await channel.messages.fetch(
			before
				? { limit: 100, before, cache: false }
				: { limit: 100, cache: false },
		);
		if (messages.size === 0) {
			return newestCursor
				? { messageCount, cursor: newestCursor }
				: { messageCount };
		}

		messageCount += messages.size;

		const oldestMessage = messages.reduce((oldest, message) =>
			message.createdTimestamp < oldest.createdTimestamp
				? message
				: oldest,
		);
		const newestMessage = messages.reduce((newest, message) =>
			BigInt(message.id) > BigInt(newest.id) ? message : newest,
		);
		if (
			!newestCursor ||
			BigInt(newestMessage.id) > BigInt(newestCursor)
		) {
			newestCursor = newestMessage.id;
		}

		const isAtPreviousCursor =
			previousCursor !== undefined &&
			messages.some(
				(message) =>
					BigInt(message.id) <= BigInt(previousCursor),
			);

		messages.forEach((message) => {
			const isAtOrBeforePreviousCursor =
				previousCursor !== undefined &&
				BigInt(message.id) <= BigInt(previousCursor);
			if (
				isAtOrBeforePreviousCursor ||
				(context.userId !== undefined &&
					message.author.id !== context.userId)
			) {
				return;
			}

			const occurrences = countOccurrences(
				message.content.toLowerCase(),
				context.searchString,
			);

			if (occurrences === 0) return;

			const day = message.createdAt.toISOString().slice(0, 10);
			context.countsByDay.set(
				day,
				(context.countsByDay.get(day) ?? 0) + occurrences,
			);
		});

		if (
			context.onProgress &&
			(messageCount === messages.size ||
				messageCount % 1000 === 0)
		) {
			// eslint-disable-next-line no-await-in-loop -- Progress updates are deliberately between sequential pages.
			await context.onProgress({
				channelIndex: context.channels.indexOf(channel),
				channelCount: context.channels.length,
				channelName: channel.name,
				messageCount,
				shouldForce: false,
			});
		}

		if (isAtPreviousCursor || messages.size !== 100) {
			return { messageCount, cursor: newestCursor };
		}

		before = oldestMessage.id;
	}
}

async function scanChannels(
	context: ScanContext,
	index: number,
): Promise<void> {
	for (
		let channelIndex = index;
		channelIndex < context.channels.length;
		channelIndex++
	) {
		const channel = context.channels[channelIndex];
		if (!channel) continue;

		// eslint-disable-next-line no-await-in-loop -- Channels must be scanned sequentially to avoid Discord rate-limit bursts.
		await context.onProgress?.({
			channelIndex,
			channelCount: context.channels.length,
			channelName: channel.name,
			messageCount: 0,
			shouldForce: true,
		});
		// eslint-disable-next-line no-await-in-loop -- Sequential channel scans preserve the existing bounded API usage.
		const result = await scanChannel(channel, context);
		if (result.cursor) {
			context.channelCursors.set(channel.id, result.cursor);
		}

		// eslint-disable-next-line no-await-in-loop -- Progress updates are deliberately between channel scans.
		await context.onProgress?.({
			channelIndex,
			channelCount: context.channels.length,
			channelName: channel.name,
			messageCount: result.messageCount,
			shouldForce: true,
		});
	}
}

async function saveTimesSaidCache(
	cacheKey: string,
	countsByDay: Map<string, number>,
	channelCursors: Map<string, string>,
) {
	await TimesSaidCache.findOneAndUpdate(
		{ cacheKey },
		{
			$set: {
				countsByDay: Object.fromEntries(countsByDay),
				channelCursors: Object.fromEntries(channelCursors),
			},
		},
		{ upsert: true, new: true, setDefaultsOnInsert: true },
	);

	const staleCaches = await TimesSaidCache.find()
		.sort({ updatedAt: -1, _id: -1 })
		.skip(5)
		.select("_id")
		.lean();
	if (staleCaches.length > 0) {
		await TimesSaidCache.deleteMany({
			_id: { $in: staleCaches.map((cache) => cache._id) },
		});
	}
}

async function loadTimesSaidCache(
	cacheKey: string,
): Promise<ITimesSaidCache | undefined> {
	try {
		const cachedResult = await TimesSaidCache.findOne({
			cacheKey,
		}).exec();
		return cachedResult ?? undefined;
	} catch (error: unknown) {
		console.error(
			"Could not load times-said cache; scanning full history.",
			error,
		);
		return undefined;
	}
}

function getCachedScanState(cache?: ITimesSaidCache) {
	return {
		countsByDay: cache
			? new Map<string, number>(cache.countsByDay)
			: new Map<string, number>(),
		channelCursors: cache
			? new Map<string, string>(cache.channelCursors)
			: new Map<string, string>(),
	};
}

function getChartData(
	countsByDay: Map<string, number>,
	firstDay: string,
	throughDate: string | undefined,
) {
	const dayLabels: string[] = [];
	const dailyCounts: number[] = [];
	const today = new Date();
	today.setUTCHours(0, 0, 0, 0);
	const startDate = new Date(`${firstDay}T00:00:00.000Z`);
	const requestedEndDate = throughDate
		? new Date(`${throughDate}T00:00:00.000Z`)
		: today;
	const endDate =
		requestedEndDate > today ? today : requestedEndDate;
	const dayCount =
		Math.floor(
			(endDate.getTime() - startDate.getTime()) / 86_400_000,
		) + 1;
	for (let offset = 0; offset < dayCount; offset++) {
		const day = new Date(startDate);
		day.setUTCDate(startDate.getUTCDate() + offset);
		const label = day.toISOString().slice(0, 10);
		dayLabels.push(label);
		dailyCounts.push(countsByDay.get(label) ?? 0);
	}

	const firstNonZeroIndex = dailyCounts.findIndex(
		(count) => count > 0,
	);
	if (firstNonZeroIndex === -1) {
		return { labels: [], counts: [] };
	}

	const maxDataPoints = 360;
	const activeDayCount = dailyCounts.length - firstNonZeroIndex;
	const bucketCount = Math.min(maxDataPoints, activeDayCount);
	const labels: string[] = [];
	const counts: number[] = [];
	for (let bucket = 0; bucket < bucketCount; bucket++) {
		const bucketStart =
			firstNonZeroIndex +
			Math.floor((bucket * activeDayCount) / bucketCount);
		const bucketEnd =
			firstNonZeroIndex +
			Math.floor(((bucket + 1) * activeDayCount) / bucketCount);
		let bucketTotal = 0;
		for (
			let dayIndex = bucketStart;
			dayIndex < bucketEnd;
			dayIndex++
		) {
			bucketTotal += dailyCounts[dayIndex]!;
		}

		labels.push(dayLabels[bucketEnd - 1]!);
		counts.push(bucketTotal);
	}

	return { labels, counts };
}

function isValidDate(value: string) {
	if (value.length !== 10 || value[4] !== "-" || value[7] !== "-") {
		return false;
	}

	for (let index = 0; index < value.length; index++) {
		if (index === 4 || index === 7) continue;

		const characterCode = value.codePointAt(index);
		if (
			characterCode === undefined ||
			characterCode < 48 ||
			characterCode > 57
		) {
			return false;
		}
	}

	const date = new Date(`${value}T00:00:00.000Z`);
	return (
		!Number.isNaN(date.getTime()) &&
		date.toISOString().slice(0, 10) === value
	);
}

function filterCountsByDateRange(
	countsByDay: Map<string, number>,
	fromDate: string | undefined,
	throughDate: string | undefined,
) {
	return new Map(
		countsByDay
			.entries()
			.filter(
				([day]) =>
					(fromDate === undefined || day >= fromDate) &&
					(throughDate === undefined || day <= throughDate),
			),
	);
}

export const data = new SlashCommandSubcommandBuilder()
	.setName("times-said")
	.setDescription(
		"Graph how often a string was said in this server",
	)
	.addStringOption((option) =>
		option
			.setName("string")
			.setDescription(
				"The string to search for (case-insensitive)",
			)
			.setMaxLength(100)
			.setRequired(true),
	)
	.addChannelOption((option) =>
		option
			.setName("channel")
			.setDescription(
				"Restrict the search to a specific channel",
			)
			.addChannelTypes(
				ChannelType.GuildText,
				ChannelType.GuildAnnouncement,
			)
			.setRequired(false),
	)
	.addUserOption((option) =>
		option
			.setName("user")
			.setDescription("Only count messages from this user")
			.setRequired(false),
	)
	.addBooleanOption((option) =>
		option
			.setName("server-wide")
			.setDescription(
				"Count messages from everyone in the server",
			)
			.setRequired(false),
	)
	.addStringOption((option) =>
		option
			.setName("chart-type")
			.setDescription("Choose the chart style")
			.addChoices(
				{ name: "Line", value: "line" },
				{ name: "Bar", value: "bar" },
			)
			.setRequired(false),
	)
	.addStringOption((option) =>
		option
			.setName("from-date")
			.setDescription("First UTC date to include (YYYY-MM-DD)")
			.setMinLength(10)
			.setMaxLength(10)
			.setRequired(false),
	)
	.addStringOption((option) =>
		option
			.setName("through-date")
			.setDescription("Last UTC date to include (YYYY-MM-DD)")
			.setMinLength(10)
			.setMaxLength(10)
			.setRequired(false),
	);

async function executeTimesSaid(
	interaction: ChatInputCommandInteraction,
) {
	const { guild } = interaction;
	if (!guild) {
		await interaction.reply({
			content: "This command can only be used in a server.",
			flags: [MessageFlags.Ephemeral],
		});
		return;
	}

	const originalSearchString = interaction.options.getString(
		"string",
		true,
	);
	const targetUser = interaction.options.getUser("user");
	const isServerWide =
		interaction.options.getBoolean("server-wide") ?? false;
	const chartType =
		interaction.options.getString("chart-type") ?? "line";
	const fromDate =
		interaction.options.getString("from-date") ?? undefined;
	const throughDate =
		interaction.options.getString("through-date") ?? undefined;
	if (targetUser && isServerWide) {
		await interaction.reply({
			content:
				"Choose either a specific user or server-wide search, not both.",
			flags: [MessageFlags.Ephemeral],
		});
		return;
	}

	if (fromDate !== undefined && !isValidDate(fromDate)) {
		await interaction.reply({
			content:
				"From date must be a real date in YYYY-MM-DD format.",
			flags: [MessageFlags.Ephemeral],
		});
		return;
	}

	if (throughDate !== undefined && !isValidDate(throughDate)) {
		await interaction.reply({
			content:
				"Through date must be a real date in YYYY-MM-DD format.",
			flags: [MessageFlags.Ephemeral],
		});
		return;
	}

	if (
		fromDate !== undefined &&
		throughDate !== undefined &&
		fromDate > throughDate
	) {
		await interaction.reply({
			content: "From date must be on or before through date.",
			flags: [MessageFlags.Ephemeral],
		});
		return;
	}

	if (!originalSearchString.trim()) {
		await interaction.reply({
			content: "The string to search for cannot be blank.",
			flags: [MessageFlags.Ephemeral],
		});
		return;
	}

	const searchString = originalSearchString.toLowerCase();
	const selectedChannelOption =
		interaction.options.getChannel("channel");
	const selectedChannel = selectedChannelOption
		? guild.channels.cache.get(selectedChannelOption.id)
		: undefined;
	const botMember = guild.members.me;

	if (!botMember) {
		throw new Error("Could not resolve the bot's server member.");
	}

	let channels: GuildTextBasedChannel[];
	if (selectedChannelOption) {
		channels =
			selectedChannel && isGuildTextBased(selectedChannel)
				? [selectedChannel]
				: [];
	} else {
		channels = guild.channels.cache
			.values()
			.filter(isGuildTextBased)
			.toArray();
	}

	if (channels.length === 0) {
		await interaction.reply({
			content:
				"No searchable text channel was selected or found.",
			flags: [MessageFlags.Ephemeral],
		});
		return;
	}

	const { readableChannels, skippedChannels } = getReadableChannels(
		channels,
		botMember,
	);

	if (selectedChannel && readableChannels.length === 0) {
		await interaction.reply({
			content:
				"I need permission to view the channel and read its message history.",
			flags: [MessageFlags.Ephemeral],
		});
		return;
	}

	if (readableChannels.length === 0) {
		await interaction.reply({
			content:
				"I don't have permission to read message history in any text channels.",
			flags: [MessageFlags.Ephemeral],
		});
		return;
	}

	await interaction.deferReply();

	const cacheKey = JSON.stringify([
		guild.id,
		isServerWide ? null : (targetUser?.id ?? interaction.user.id),
		searchString,
		selectedChannel?.id ?? null,
		readableChannels.map((channel) => channel.id).toSorted(),
	]);
	const cachedResult = await loadTimesSaidCache(cacheKey);

	const { countsByDay, channelCursors } =
		getCachedScanState(cachedResult);
	const activeChannels = new Set<string>();
	let lastProgressUpdate = Date.now();
	let canEditInteraction = true;
	let dmProgressMessage: Message | undefined;
	const interactionLifetimeMs = 15 * 60 * 1000;
	const deliverResult = async (
		content: string,
		files?: AttachmentBuilder[],
	) => {
		const isInteractionExpired =
			Date.now() - interaction.createdTimestamp >=
			interactionLifetimeMs;

		if (canEditInteraction && !isInteractionExpired) {
			try {
				if (files) {
					await interaction.editReply({
						content,
						files,
						allowedMentions: { parse: [] },
					});
				} else {
					await interaction.editReply({
						content,
						allowedMentions: { parse: [] },
					});
				}

				return;
			} catch (error: unknown) {
				canEditInteraction = false;
				console.warn(
					"Times-said interaction reply is no longer available; sending results by DM.",
					error,
				);
			}
		}

		const dmPayload = files ? { content, files } : { content };
		await interaction.user
			.send(dmPayload)
			.catch((error: unknown) => {
				console.warn(
					"Could not DM times-said results.",
					error,
				);
			});
	};

	const updateProgressMessage = async (content: string) => {
		if (canEditInteraction) {
			try {
				await interaction.editReply({ content });
				return;
			} catch (error: unknown) {
				canEditInteraction = false;
				console.warn(
					"Could not update times-said scan progress; sending updates by DM.",
					error,
				);
			}
		}

		if (dmProgressMessage) {
			try {
				dmProgressMessage = await dmProgressMessage.edit({
					content,
				});
				return;
			} catch (error: unknown) {
				console.warn(
					"Could not edit times-said DM progress.",
					error,
				);
				dmProgressMessage = undefined;
			}
		}

		try {
			dmProgressMessage = await interaction.user.send({
				content,
			});
		} catch (error: unknown) {
			console.warn(
				"Could not DM times-said scan progress.",
				error,
			);
		}
	};

	const updateScanProgress = async (update: ProgressUpdate) => {
		const {
			channelIndex,
			channelCount,
			channelName,
			messageCount,
			shouldForce,
		} = update;
		if (!canEditInteraction) return;

		const now = Date.now();
		if (!shouldForce && now - lastProgressUpdate < 2000) return;

		let content: string;
		if (shouldForce) {
			if (activeChannels.has(channelName)) {
				activeChannels.delete(channelName);
				content = `Scanned ${channelIndex + 1}/${channelCount} channels. Last: #${channelName} (${messageCount.toLocaleString()} messages)`;
			} else {
				activeChannels.add(channelName);
				content = `Scanning channel ${channelIndex + 1}/${channelCount}: #${channelName}`;
			}
		} else {
			content = `Scanning channel ${channelIndex + 1}/${channelCount}: #${channelName} (${messageCount.toLocaleString()} messages scanned)`;
		}

		lastProgressUpdate = now;
		await updateProgressMessage(content);
	};

	await scanChannels(
		{
			channels: readableChannels,
			userId: isServerWide
				? undefined
				: (targetUser?.id ?? interaction.user.id),
			searchString,
			countsByDay,
			channelCursors,
			onProgress: updateScanProgress,
		},
		0,
	);
	try {
		await saveTimesSaidCache(
			cacheKey,
			countsByDay,
			channelCursors,
		);
	} catch (error: unknown) {
		console.error("Could not save times-said cache.", error);
	}

	const filteredCountsByDay = filterCountsByDateRange(
		countsByDay,
		fromDate,
		throughDate,
	);
	const totalMatches = filteredCountsByDay
		.values()
		.reduce((total, count) => total + count, 0);
	const scope = selectedChannel
		? `#${selectedChannel.name}`
		: guild.name;
	const targetLabel = isServerWide
		? "for everyone"
		: targetUser
			? `for ${targetUser.username}`
			: "for you";
	const dateRangeLabel =
		fromDate !== undefined || throughDate !== undefined
			? ` (${fromDate ?? "earliest available date"} to ${throughDate ?? "today"} UTC)`
			: "";
	const skippedNote =
		skippedChannels > 0
			? `\nSkipped ${skippedChannels} channel(s) without message-history access.`
			: "";

	if (totalMatches === 0) {
		await deliverResult(
			`No messages containing “${originalSearchString}” were found ${targetLabel} in ${scope}${dateRangeLabel}.${skippedNote}`,
		);
		return;
	}

	const firstDay = filteredCountsByDay
		.keys()
		.toArray()
		.toSorted()
		.find((day) => (filteredCountsByDay.get(day) ?? 0) > 0)!;
	const { labels, counts } = getChartData(
		filteredCountsByDay,
		firstDay,
		throughDate,
	);

	await updateProgressMessage(
		"Scan complete. Generating the chart...",
	);

	const quickChartModule = await import("quickchart-js");
	const quickChartConstructor = quickChartModule.default;
	if (!isQuickChartConstructor(quickChartConstructor)) {
		throw new TypeError(
			"quickchart-js did not export a constructor.",
		);
	}

	// eslint-disable-next-line new-cap -- The naming convention requires camelCase here.
	const chart = new quickChartConstructor()
		.setWidth(1000)
		.setHeight(500)
		.setBackgroundColor("white")
		.setVersion("3.9.1")
		.setConfig({
			type: chartType,
			data: {
				labels,
				datasets: [
					{
						label: "Times said",
						data: counts,
						borderColor: "#5865F2",
						backgroundColor: "rgba(88, 101, 242, 0.18)",
						...(chartType === "line" && {
							fill: true,
							tension: 0.2,
						}),
					},
				],
			},
			options: {
				plugins: {
					title: {
						display: true,
						text: `Occurrences of “${originalSearchString}” in ${scope}, ${targetLabel}${dateRangeLabel}`,
					},
					legend: { display: false },
				},
				scales: {
					x: { title: { display: true, text: "Date" } },
					y: {
						beginAtZero: true,
						title: {
							display: true,
							text: "Occurrences",
						},
					},
				},
			},
		});
	const chartImage = await chart.toBinary();
	const attachment = new AttachmentBuilder(
		Buffer.from(chartImage),
		{
			name: "times-said.png",
		},
	);

	await deliverResult(
		`“${originalSearchString}” appeared ${totalMatches} time(s) ${targetLabel} in ${scope}${dateRangeLabel}, starting ${firstDay}.${skippedNote}`,
		[attachment],
	);
}

export async function execute(
	interaction: ChatInputCommandInteraction,
) {
	if (isGraphRunning) {
		await interaction.reply({
			content:
				"A times-said graph is already running. Please try again later.",
			flags: [MessageFlags.Ephemeral],
		});
		return;
	}

	isGraphRunning = true;
	try {
		await executeTimesSaid(interaction);
	} finally {
		isGraphRunning = false;
	}
}
