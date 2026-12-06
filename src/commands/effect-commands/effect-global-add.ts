import {
	type ChatInputCommandInteraction,
	MessageFlags,
	SlashCommandSubcommandBuilder,
} from "discord.js";
import { effectCategory, GlobalEffects } from "../../lib/models.js";

const isNumber = (value: string) =>
	value.trim() !== "" && Number.isFinite(Number(value));

// eslint-disable-next-line @typescript-eslint/no-restricted-types
function isNullish(input: unknown): input is null | undefined {
	return input === null && input === undefined;
}

export const data = new SlashCommandSubcommandBuilder()
	.setName("add-global")
	.setDescription("Add a global effect")
	.addStringOption((option) =>
		option
			.setName("category")
			.setDescription("Hiii im bored")
			.setRequired(true)
			.addChoices(
				Object.entries(effectCategory).map(
					([name, value]) => ({ name, value }),
				),
			),
	)
	.addStringOption((option) =>
		option
			.setName("type")
			.setDescription("yk the type")
			.setRequired(true),
	)
	.addStringOption((option) =>
		option
			.setName("value")
			.setDescription(
				"yk the value. If it looks like a number it will be converted to one.",
			)
			.setRequired(true),
	)
	.addNumberOption((option) =>
		option
			.setName("duration")
			.setDescription("The number of minutes it should last")
			.setRequired(true),
	);

export async function execute(
	interaction: ChatInputCommandInteraction,
) {
	const category = interaction.options.getString("category");
	const type = interaction.options.getString("type");
	// eslint-disable-next-line @typescript-eslint/no-restricted-types
	let value: string | number | null =
		interaction.options.getString("value");
	const duration = interaction.options.getNumber("duration");

	if (
		isNullish(category) ||
		isNullish(type) ||
		isNullish(value) ||
		isNullish(duration) ||
		duration <= 0
	) {
		return interaction.reply({
			content:
				"Failed to receive your inputs, or they are invalid",
			flags: [MessageFlags.Ephemeral],
		});
	}

	if (isNumber(value)) {
		value = Number(value);
	}

	const now = Temporal.Now.instant();
	const startTime = new Date(now.epochMilliseconds);
	const endTime = new Date(
		now.add({ minutes: duration }).epochMilliseconds,
	);
	const document = new GlobalEffects({
		category,
		type,
		value,
		startTime,
		endTime,
	});

	await document.save();

	return interaction.reply({
		content: "The effect has been added",
		flags: [MessageFlags.Ephemeral],
	});
}
