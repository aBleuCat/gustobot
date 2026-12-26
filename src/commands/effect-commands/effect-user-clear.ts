import {
	type ChatInputCommandInteraction,
	MessageFlags,
	SlashCommandSubcommandBuilder,
} from "discord.js";
import { UserEffects } from "../../lib/models.js";

export const data = new SlashCommandSubcommandBuilder()
	.setName("clear-user")
	.setDescription("Remove all effects from a user")
	.addUserOption((option) =>
		option
			.setName("target")
			.setDescription("The user to remove the effects from")
			.setRequired(true),
	);

export async function execute(
	interaction: ChatInputCommandInteraction,
) {
	const target = interaction.options.getUser("target");
	if (!target) {
		return interaction.reply({
			content: "Could not receive your inputs",
			flags: [MessageFlags.Ephemeral],
		});
	}

	await UserEffects.findOneAndUpdate(
		{ userId: target.id },
		{ $set: { effects: [] } },
	);
	return interaction.reply({
		content: `All effects have been removed from user <@${target.id}>`,
		flags: [MessageFlags.Ephemeral],
	});
}
