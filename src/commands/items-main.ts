import {
	SlashCommandBuilder,
	type ChatInputCommandInteraction,
	type AutocompleteInteraction,
} from "discord.js";
import { SubcommandLoader } from "./lib/subcommand-loader.js";

const mainCommand = new SlashCommandBuilder()
	.setName("items")
	.setDescription("All item-related commands");

const loader = new SubcommandLoader(
	mainCommand,
	import.meta.url,
	"items-commands",
);

// eslint-disable-next-line unicorn/no-top-level-side-effects
await loader.load();

const horsesCommand = {
	data: mainCommand,
	async execute(interaction: ChatInputCommandInteraction) {
		// The class handles
		await loader.execute(interaction);
	},
	async autocomplete(interaction: AutocompleteInteraction) {
		await loader.autocomplete(interaction);
	},
};

export default horsesCommand;
