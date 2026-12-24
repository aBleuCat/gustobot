import {
	type ChatInputCommandInteraction,
	MessageFlags,
	SlashCommandSubcommandBuilder,
} from "discord.js";
import { ServerEffects } from "../../lib/models.js";

export const data = new SlashCommandSubcommandBuilder()
	.setName("clear-server")
	.setDescription("Remove all effects from this server");

export async function execute(
	interaction: ChatInputCommandInteraction,
) {
	const { guildId } = interaction;
	if (!guildId) {
		return interaction.reply({
			content: "Server effects can only be cleared in a server",
			flags: [MessageFlags.Ephemeral],
		});
	}

	await ServerEffects.findOneAndUpdate(
		{ guildId },
		{ $set: { effects: [] } },
	);
	return interaction.reply({
		content: "All effects have been removed from this server",
		flags: [MessageFlags.Ephemeral],
	});
}
