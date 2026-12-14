import { Buffer } from "node:buffer";
import {
	AttachmentBuilder,
	ChannelType,
	MessageFlags,
	PermissionFlagsBits,
	type ChatInputCommandInteraction,
	type GuildMember,
	type GuildTextBasedChannel,
	SlashCommandSubcommandBuilder,
} from "discord.js";
import { isGuildTextBased } from "../../type-utils.js";

type QuickChartInstance = {
	setWidth(width: number): QuickChartInstance;
	setHeight(height: number): QuickChartInstance;
	setBackgroundColor(color: string): QuickChartInstance;
	setVersion(version: string): QuickChartInstance;
	setConfig(config: Record<string, unknown>): QuickChartInstance;
	toBinary(): Promise<Uint8Array>;
};

type QuickChartConstructor = new () => QuickChartInstance;
type ScanContext = {
	channels: GuildTextBasedChannel[];
	userId: string;
	searchString: string;
	countsByDay: Map<string, number>;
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
	userId: string,
	searchString: string,
	countsByDay: Map<string, number>,
) {
	async function scanPage(before?: string): Promise<void> {
		const messages = await channel.messages.fetch(
			before ? { limit: 100, before } : { limit: 100 },
		);
		if (messages.size === 0) return;

		const oldestMessage = messages.reduce((oldest, message) =>
			message.createdTimestamp < oldest.createdTimestamp
				? message
				: oldest,
		);

		messages.forEach((message) => {
			if (message.author.id !== userId) return;

			const occurrences = countOccurrences(
				message.content.toLowerCase(),
				searchString,
			);
			if (occurrences === 0) return;

			const day = message.createdAt.toISOString().slice(0, 10);
			countsByDay.set(
				day,
				(countsByDay.get(day) ?? 0) + occurrences,
			);
		});

		if (messages.size === 100) {
			await scanPage(oldestMessage.id);
		}
	}

	await scanPage();
}

async function scanChannels(
	context: ScanContext,
	index: number,
): Promise<void> {
	const channel = context.channels[index];
	if (!channel) return;

	await scanChannel(
		channel,
		context.userId,
		context.searchString,
		context.countsByDay,
	);
	await scanChannels(context, index + 1);
}

export const data = new SlashCommandSubcommandBuilder()
	.setName("times-said")
	.setDescription(
		"Graph how often you have said a string in this server",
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
	);

export async function execute(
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

	const countsByDay = new Map<string, number>();
	await scanChannels(
		{
			channels: readableChannels,
			userId: interaction.user.id,
			searchString,
			countsByDay,
		},
		0,
	);

	const totalMatches = countsByDay
		.values()
		.reduce((total, count) => total + count, 0);
	const scope = selectedChannel
		? `#${selectedChannel.name}`
		: guild.name;
	const skippedNote =
		skippedChannels > 0
			? `\nSkipped ${skippedChannels} channel(s) without message-history access.`
			: "";

	if (totalMatches === 0) {
		await interaction.editReply({
			content: `No messages containing “${originalSearchString}” were found for you in ${scope}.${skippedNote}`,
			allowedMentions: { parse: [] },
		});
		return;
	}

	const firstDay = countsByDay.keys().toArray().toSorted()[0]!;
	const labels: string[] = [];
	const cumulativeCounts: number[] = [];
	let cumulativeCount = 0;
	const today = new Date();
	today.setUTCHours(0, 0, 0, 0);
	const startDate = new Date(`${firstDay}T00:00:00.000Z`);
	const dayCount =
		Math.floor(
			(today.getTime() - startDate.getTime()) / 86_400_000,
		) + 1;
	for (let offset = 0; offset < dayCount; offset++) {
		const day = new Date(startDate);
		day.setUTCDate(startDate.getUTCDate() + offset);
		const label = day.toISOString().slice(0, 10);
		cumulativeCount += countsByDay.get(label) ?? 0;
		labels.push(label);
		cumulativeCounts.push(cumulativeCount);
	}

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
			type: "line",
			data: {
				labels,
				datasets: [
					{
						label: "Times said",
						data: cumulativeCounts,
						borderColor: "#5865F2",
						backgroundColor: "rgba(88, 101, 242, 0.18)",
						fill: true,
						tension: 0.2,
					},
				],
			},
			options: {
				plugins: {
					title: {
						display: true,
						text: `Occurrences of “${originalSearchString}” in ${scope}`,
					},
					legend: { display: false },
				},
				scales: {
					x: { title: { display: true, text: "Date" } },
					y: {
						beginAtZero: true,
						title: {
							display: true,
							text: "Cumulative occurrences",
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

	await interaction.editReply({
		content: `You said “${originalSearchString}” ${totalMatches} time(s) in ${scope}, starting ${firstDay}.${skippedNote}`,
		files: [attachment],
		allowedMentions: { parse: [] },
	});
}
