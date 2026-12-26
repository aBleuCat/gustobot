/* eslint-disable id-denylist -- the ban on command is unnecessary here */
// Node.js
import process from "node:process";
import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
// .env
import dotenv from "dotenv";
// Libraries
import {
	Client,
	GatewayIntentBits,
	Collection,
	Events,
	REST,
	Routes,
	SlashCommandBuilder,
	type RESTPostAPIChatInputApplicationCommandsJSONBody,
	ApplicationIntegrationType,
	InteractionContextType,
} from "discord.js";
import mongoose from "mongoose";
import { backfillCustomItemIds } from "./lib/models.js";
// Types
import type { Command } from "./types.js";
// Handlers
import registerInteractionHandler from "./lib/handlers/interaction-handler.js";
import registerMessageHandler from "./lib/handlers/message-handler.js";
// MCP
import { handleMcpRequest } from "./mcp.js";
// Tasks
import { startRoleReverter } from "./lib/tasks/role-reverter.js";
import { startResourceMonitor } from "./lib/tasks/resource-monitor.js";
import { startMessageCacheCleanup } from "./lib/tasks/message-cache-cleanup.js";
import { startStatusChecker } from "./lib/tasks/status-checker.js";
import { startHorseLeaderboardStatsTask } from "./lib/tasks/horse-leaderboard-stats.js";
import { startDailyStatsArchiveTask } from "./lib/tasks/daily-stats-archive.js";
// Logging
import { logToAllModChannels } from "./lib/helpers/mod-log.js";
import dmAdmin from "./lib/helpers/dm-log.js";
import devLog, { initDevLog } from "./lib/helpers/dev-log.js";
import { immutConfig } from "./lib/config.js";
import initOrbital from "./lib/helpers/orbital-master.js";
import { startPresenceRotation } from "./lib/tasks/presence-rotation.js";
import { startEffectCleanupTask } from "./lib/tasks/effect-cleanup.js";
import { registerEmojiHelper } from "./lib/helpers/emoji-helpers.js";

dotenv.config();

const isDev = process.argv[2] === "dev";

if (isDev) {
	if (!process.env.BETA_TOKEN)
		{throw new Error("BETA_TOKEN not found in .env");}

	if (!process.env.BETA_CLIENT_ID)
		{throw new Error("BETA_CLIENT_ID not found in .env");}

	if (!process.env.BETA_GUILD_ID)
		{throw new Error("BETA_GUILD_ID not found in .env");}

	if (!process.env.BETA_MONGO_URI)
		{throw new Error("BETA_MONGO_URI not found in .env");}
} else {
	if (!process.env.TOKEN)
		{throw new Error("Bot token not found in .env");}

	if (!process.env.CLIENT_ID)
		{throw new Error("Client ID not found in .env");}

	if (!process.env.GUILD_ID)
		{throw new Error("Guild ID not found in .env");}

	if (!process.env.MONGO_URI)
		{throw new Error("Mongo URI not found in .env");}
}

const envToken = isDev ? process.env.BETA_TOKEN : process.env.TOKEN;
const envClientId = isDev
	? process.env.BETA_CLIENT_ID
	: process.env.CLIENT_ID;
const envGuildId = isDev
	? process.env.BETA_GUILD_ID
	: process.env.GUILD_ID;
const envMongoUri = isDev
	? process.env.BETA_MONGO_URI
	: process.env.MONGO_URI;

// Narrow from string | undefined — guaranteed by the throws above
if (!envToken || !envClientId || !envGuildId || !envMongoUri)
	{throw new Error(
		"Required env vars missing after validation (should be unreachable)",
	);}

const PORT = Number.parseInt(process.env.PORT ?? "8000", 10);

const thisFileExtension = import.meta.url.endsWith(".ts")
	? ".ts"
	: ".js";
/* eslint-disable @typescript-eslint/naming-convention */
const { GuildInstall, UserInstall } = ApplicationIntegrationType;
const { Guild, BotDM, PrivateChannel } = InteractionContextType;
/* eslint-enable @typescript-eslint/naming-convention */
// Client init
const client = new Client({
	intents: [
		GatewayIntentBits.Guilds,
		GatewayIntentBits.GuildMessages,
		GatewayIntentBits.MessageContent,
		GatewayIntentBits.GuildMembers,
		GatewayIntentBits.GuildVoiceStates,
	],
	allowedMentions: {
		parse: ["users", "roles"],
	},
});

client.commands = new Collection();

// HTTP: /mcp (authenticated MCP endpoint) + / health check
const webServer = http.createServer((request, result) => {
	const { pathname } = new URL(request.url ?? "/", "http://localhost");
	if (pathname === "/mcp" || pathname.startsWith("/mcp/")) {
		handleMcpRequest(request, result, client).catch((error: unknown) => {
			console.error("MCP request failed:", error);
			if (!result.headersSent) {
				result.writeHead(500, { "Content-Type": "application/json" });
				result.end(
					JSON.stringify({
						jsonrpc: "2.0",
						error: { code: -32_603, message: "Internal server error" },
						id: null,
					}),
				);
			}
		});
		return;
	}

	result.writeHead(200, { "Content-Type": "text/plain" });
	result.end("online");
});
webServer.listen(PORT, "0.0.0.0", () => {
	console.log(`Web server routing active on port ${PORT}`);
	console.log(
		process.env.MCP_AUTH_TOKEN
			? "MCP endpoint enabled at /mcp"
			: "MCP endpoint disabled (MCP_AUTH_TOKEN not set)",
	);
});

function isCommand(commandObject: unknown): commandObject is Command {
	if (!commandObject) return false;
	if (typeof commandObject !== "object") return false;
	for (const [key, value] of Object.entries(commandObject)) {
		if (key === "data" && value instanceof SlashCommandBuilder)
			{continue;}

		if (key === "execute" && typeof value === "function")
			{continue;}

		if (key === "autocomplete" && typeof value === "function")
			{continue;}

		return false;
	}

	return true;
}

type LoaderResult = [
	commandsData: RESTPostAPIChatInputApplicationCommandsJSONBody[],
	validCommands: Command[],
];

async function loadCommandsHelper(
	files: string[],
	baseDir: string,
): Promise<LoaderResult> {
	const commandsData: RESTPostAPIChatInputApplicationCommandsJSONBody[] =
		[];
	const validCommands: Command[] = [];

	// Map files to dynamic import promises for concurrent execution
	const commandPromises = files.map(async (file) => {
		const filePath = path.join(baseDir, file);
		const fileUrl = pathToFileURL(filePath).href;

		const commandModule: unknown = await import(fileUrl);
		if (
			commandModule &&
			typeof commandModule === "object" &&
			"default" in commandModule
		)
			{return commandModule.default;}

		return commandModule;
	});

	// Resolve them all at once
	const rawCommands = await Promise.all(commandPromises);

	for (const [index, command] of rawCommands.entries()) {
		if (!isCommand(command)) {
			const fileName = files[index];
			console.warn(
				`[WARNING] The command file "${fileName}" failed validation and was skipped.`,
			);
			continue;
		}

		// Only apply defaults if integrationTypes & contextTypes haven't been manually set in the file
		if (!command.data.integration_types) {
			command.data.setIntegrationTypes([
				GuildInstall,
				UserInstall,
			]);
		}

		if (!command.data.contexts) {
			command.data.setContexts([Guild, BotDM, PrivateChannel]);
		}

		commandsData.push(command.data.toJSON());
		validCommands.push(command);
	}

	return [commandsData, validCommands];
}

// Load global commands
const commandsPath = path.resolve(import.meta.dirname, "commands");
const globalCommandFiles = fs
	.readdirSync(commandsPath)
	.filter(
		(file) =>
			file.endsWith(thisFileExtension) &&
			!file.endsWith(".d.ts"),
	);
const [globalCommandsData, validCommands] = await loadCommandsHelper(
	globalCommandFiles,
	commandsPath,
);
for (const command of validCommands)
	{client.commands.set(command.data.name, command);}

console.log(
	`Successfully validated ${validCommands.length} global commands.`,
);

// Ready event
client.once(Events.ClientReady, () => {
	(async () => {
		// Make sure client has user
		if (!client.user)
			{throw new Error(
				"Client does not have user for some reason",
			);}

		if (isDev)
			{console.log("[DEV MODE] Running with beta credentials");}

		console.log(`Logged in as ${client.user.tag}`);
		startPresenceRotation(client);
		const options = {
			hostname: "discord.com",
			port: 443,
			path: "/api/v10/gateway",
			method: "GET",
			headers: { "User-Agent": "RenderDiagnostic/1.0" },
		};

		const request = https.request(options, (result) => {
			console.log(
				`[DIAGNOSTIC] Discord API Status: ${result.statusCode}`,
			);
			if (result.statusCode === 429) {
				devLog(
					`⚠️ **ERROR**: IP Banned. Discord is rate-limiting this Render IP.`,
				).catch(() => undefined);
				console.log(
					`⚠️ **ERROR**: IP Banned. Discord is rate-limiting this Render IP. Status ${result.statusCode}`,
				);
			} else if (result.statusCode === 200) {
				devLog(
					`✅ **Network OK**: Discord API is reachable.`,
				).catch(() => undefined);
				console.log(
					`✅ **Network OK**: Discord API is reachable.`,
				);
			} else {
				devLog(
					`⚠️ **API Warning**: Received status ${result.statusCode} from Discord.`,
				).catch(() => undefined);
				console.log(
					`⚠️ **API Warning**: Received status ${result.statusCode} from Discord.`,
				);
			}
		});

		request.on("error", (error) => {
			console.error(
				`[DIAGNOSTIC] Network Error: ${error.message}`,
			);
			devLog(
				`❌ **Network Failure**: Could not reach Discord. Error: ${error.message}`,
			).catch(() => undefined);
		});
		request.end();
		// DM log: bot startup
		dmAdmin(
			client,
			`[DMLOG] Bot started as ${client.user.tag}`,
		).catch(() => undefined);

		// Send startup message to modlog channel for each guild
		logToAllModChannels(
			client,
			"Bot has started up and is online",
		).catch((error: unknown) => {
			console.error(
				"Failed to send startup message via modchannels",
				error,
			);
		});

		// Initialize devLog and send startup message
		await initDevLog(client);
		devLog("Bot system initialized and devLog is active.").catch(
			(error: unknown) => {
				console.error(
					"Failed to send devLog initialization message",
					error,
				);
			},
		);

		const rest = new REST({ version: "10" }).setToken(envToken);
		try {
			console.log("Refreshing commands...");
			devLog("Refreshing commands...").catch(
				(error: unknown) => {
					console.error(
						"Failed to send devLog refreshing commands message",
						error,
					);
				},
			);
			if (isDev) {
				// Dev: all commands go to the beta guild only
				await rest.put(
					Routes.applicationGuildCommands(
						envClientId,
						envGuildId,
					),
					{
						body: [
							...globalCommandsData,
						],
					},
				);
			} else {
				await rest.put(
					Routes.applicationCommands(envClientId),
					{ body: globalCommandsData },
				);
			}

			console.log("Commands reloaded");
			devLog("Commands reloaded").catch((error: unknown) => {
				console.error(
					"Could not send command reload success message to devLog",
					error,
				);
			});
		} catch (error) {
			console.error(error);
			const errorForDevLog =
				error instanceof Error
					? error.message
					: "Command loading failed";
			devLog(errorForDevLog).catch((error: unknown) => {
				console.error(
					"Could not send error to devLog",
					error,
				);
			});
		}

		void initOrbital(client);
		await registerEmojiHelper(client);
	})();
});

// Command execution DM log
client.on("interactionCreate", (interaction) => {
	(async (interaction) => {
		if (!interaction.isCommand()) return;
		const message = `Command: /${interaction.commandName} 
		by ${interaction.user.tag} (${interaction.user.id}) 
		in guild ${interaction.guildId}`;
		void dmAdmin(client, `[DMLOG] ${message}`);
		devLog(message).catch((error: unknown) => {
			console.error(
				`Failed to send message to devLog\nThe message was ${message}\nError:`,
				error,
			);
		});
	})(interaction);
});

// Register interaction handler immediately (doesn't need DB)
registerInteractionHandler(client);
startResourceMonitor(client);
startMessageCacheCleanup();
startStatusChecker();

// Connect to DB first, then start bot and DB-dependent tasks
try {
	await mongoose.connect(envMongoUri, {
		bufferCommands: true, // Allow buffering
		serverSelectionTimeoutMS: 30 * immutConfig.SECOND_MS, // Give it 30 seconds to find the server
	});
	console.log("db connected");
	await backfillCustomItemIds();

	// Only start DB-dependent tasks after connection is established
	registerMessageHandler(client);
	startRoleReverter(client);
	startHorseLeaderboardStatsTask();
	startDailyStatsArchiveTask();
	startEffectCleanupTask();
	await client.login(envToken);
} catch (error: unknown) {
	throw new Error(
		`Failed to connect to MongoDB, or its dependent tasks failed`,
		{ cause: error },
	);
}

// Prevent unhandled promise rejections from crashing the bot
process.on("unhandledRejection", (error) => {
	console.error("Unhandled Rejection:", error);
});
process.on("uncaughtException", (error) => {
	console.error("Uncaught Exception:", error);
});
