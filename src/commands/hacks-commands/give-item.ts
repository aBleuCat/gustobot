import {
	MessageFlags,
	SlashCommandSubcommandBuilder,
	type AutocompleteInteraction,
	type ChatInputCommandInteraction,
} from "discord.js";
import { allItems } from "../../data/items.js";
import { UserItems } from "../../lib/models.js";

function parseCustomValues(
	input: string,
): Record<string, number> | string {
	const values: Record<string, number> = {};
	for (const entry of input.split(",")) {
		const separatorIndex = entry.indexOf("=");
		if (separatorIndex < 1) {
			return "Enter values as `field=number`, separated by commas.";
		}

		const key = entry.slice(0, separatorIndex).trim();
		const valueText = entry.slice(separatorIndex + 1).trim();
		const value = Number(valueText);
		const hasValidKey = [...key].every(
			(character) =>
				(character >= "a" && character <= "z") ||
				(character >= "A" && character <= "Z") ||
				(character >= "0" && character <= "9") ||
				character === "_" ||
				character === "-",
		);
		if (
			!valueText ||
			!hasValidKey ||
			["__proto__", "constructor", "prototype"].includes(key) ||
			!Number.isFinite(value) ||
			Object.hasOwn(values, key)
		) {
			return `Invalid custom value: \`${entry.trim()}\`. Field names must be unique and values must be finite numbers.`;
		}

		values[key] = value;
	}

	return values;
}

export const data = new SlashCommandSubcommandBuilder()
	.setName("giveitem")
	.setDescription("Give an item to a user")
	.addUserOption((option) =>
		option
			.setName("target")
			.setDescription("The user to give the item to")
			.setRequired(true),
	)
	.addStringOption((option) =>
		option
			.setName("item")
			.setDescription("The item to give")
			.setRequired(true)
			.setAutocomplete(true),
	)
	.addIntegerOption((option) =>
		option
			.setName("amount")
			.setDescription("How many items to give")
			.setMinValue(1)
			.setMaxValue(1000)
			.setRequired(true),
	)
	.addStringOption((option) =>
		option
			.setName("custom-values")
			.setDescription(
				"Custom item values as field=number, separated by commas",
			)
			.setMaxLength(1000)
			.setRequired(false),
	);

export async function autocomplete(
	interaction: AutocompleteInteraction,
): Promise<void> {
	const focused = interaction.options
		.getFocused()
		.toLocaleLowerCase();
	const choices = Object.entries(allItems)
		.filter(([key, item]) =>
			[key, item.config.slug, item.config.name].some((value) =>
				value.toLocaleLowerCase().includes(focused),
			),
		)
		.slice(0, 25)
		.map(([, item]) => ({
			name: `${item.config.name}${item.config.customizable ? " (customizable)" : ""}`.slice(
				0,
				100,
			),
			value: item.config.slug,
		}));

	await interaction.respond(choices);
}

export async function execute(
	interaction: ChatInputCommandInteraction,
): Promise<void> {
	const target = interaction.options.getUser("target", true);
	const itemSlug = interaction.options.getString("item", true);
	const amount = interaction.options.getInteger("amount", true);
	const customValuesInput =
		interaction.options.getString("custom-values");
	const item = Object.values(allItems).find(
		(candidate) => candidate.config.slug === itemSlug,
	);

	if (!item) {
		await interaction.reply({
			content: "That item does not exist.",
			flags: [MessageFlags.Ephemeral],
		});
		return;
	}

	if (item.config.customizable) {
		if (!customValuesInput) {
			await interaction.reply({
				content:
					"This item is customizable. Provide its values as `field=number`, separated by commas.",
				flags: [MessageFlags.Ephemeral],
			});
			return;
		}

		const customValues = parseCustomValues(customValuesInput);
		if (typeof customValues === "string") {
			await interaction.reply({
				content: customValues,
				flags: [MessageFlags.Ephemeral],
			});
			return;
		}

		const customizableItems = Array.from(
			{ length: amount },
			() => ({
				name: item.config.slug,
				data: { ...customValues },
			}),
		);
		await UserItems.updateOne(
			{ userId: target.id },
			{
				$push: {
					customizableItems: { $each: customizableItems },
				},
			},
			{ upsert: true, setDefaultsOnInsert: true },
		);
	} else {
		if (customValuesInput) {
			await interaction.reply({
				content:
					"This item is not customizable, so custom values cannot be provided.",
				flags: [MessageFlags.Ephemeral],
			});
			return;
		}

		await UserItems.updateOne(
			{ userId: target.id },
			{ $inc: { [`basicItems.${item.config.slug}`]: amount } },
			{ upsert: true, setDefaultsOnInsert: true },
		);
	}

	await interaction.reply({
		content: `Gave ${amount} ${item.config.name}${amount === 1 ? "" : "s"} to <@${target.id}>.`,
		flags: [MessageFlags.Ephemeral],
	});
}
