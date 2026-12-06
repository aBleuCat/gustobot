import {
	type ChatInputCommandInteraction,
	MessageFlags,
	SlashCommandSubcommandBuilder,
} from "discord.js";
import { GlobalEffects } from "../../lib/models.js";

export const data = new SlashCommandSubcommandBuilder()
	.setName("clear-global")
	.setDescription("Remove all global effects");

export async function execute(
	interaction: ChatInputCommandInteraction,
) {
	await GlobalEffects.deleteMany({});
	return interaction.reply({
		content: "All global effects have been removed",
		flags: [MessageFlags.Ephemeral],
	});
}
