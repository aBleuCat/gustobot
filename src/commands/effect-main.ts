import {
	SlashCommandBuilder,
	MessageFlags,
	type ChatInputCommandInteraction,
} from "discord.js";
import { immutConfig } from "../lib/config.js";
import { SubcommandLoader } from "./lib/subcommand-loader.js";

const { ADMINS } = immutConfig;

const mainCommand = new SlashCommandBuilder()
	.setName("effect")
	.setDescription("Admin effect commands");

const loader = new SubcommandLoader(
	mainCommand,
	import.meta.url,
	"effect-commands",
);

// eslint-disable-next-line unicorn/no-top-level-side-effects
await loader.load();

const effectsCommand = {
	data: mainCommand,
	async execute(interaction: ChatInputCommandInteraction) {
		if (!ADMINS.has(interaction.user.id)) {
			return interaction.reply({
				content: "you cannot do that bro",
				flags: [MessageFlags.Ephemeral],
			});
		}

		await loader.execute(interaction);
	},
};

export default effectsCommand;
