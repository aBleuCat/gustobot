import {
	MessageFlags,
	SlashCommandSubcommandBuilder,
	type AutocompleteInteraction,
	type ChatInputCommandInteraction,
} from "discord.js";
import mongoose from "mongoose";
import { allItems } from "../../data/items.js";
import { UserItems } from "../../lib/models.js";
import { confirmAndUseItem } from "../lib/item-use-helper.js";

const CUSTOM_ITEM_PREFIX = "custom:";

export const data = new SlashCommandSubcommandBuilder()
	.setName("use")
	.setDescription("Use an item from your inventory")
	.addStringOption((option) =>
		option
			.setName("item")
			.setDescription("The item you want to use")
			.setRequired(true)
			.setAutocomplete(true),
	);

export async function autocomplete(
	interaction: AutocompleteInteraction,
): Promise<void> {
	try {
		const inventory = await UserItems.findOne({
			userId: interaction.user.id,
		});
		const registeredItems = Object.values(allItems);
		const choices: Array<{ name: string; value: string }> = [];

		for (const [slug, count] of inventory?.basicItems ?? []) {
			if (count < 1) continue;

			const item = registeredItems.find(
				(candidate) =>
					candidate.config.slug === slug &&
					!candidate.config.customizable,
			);
			if (!item) continue;

			choices.push({
				name: `${item.config.name} (x${count})`.slice(0, 100),
				value: slug,
			});
		}

		for (const customItem of inventory?.customizableItems ?? []) {
			const item = registeredItems.find(
				(candidate) =>
					candidate.config.customizable &&
					[
						candidate.config.name,
						candidate.config.slug,
					].includes(customItem.name),
			);
			if (!item) continue;

			const visibleFields = item.config
				.visibleProps(customItem.data)
				.map(
					(prop) =>
						`${item.config.customDataKeyName(prop)}: ${customItem.data.get(prop) ?? "—"}`,
				)
				.join(", ");
			const description = visibleFields
				? ` — ${visibleFields}`
				: "";
			choices.push({
				name: `${item.config.name}${description}`.slice(
					0,
					100,
				),
				value: `${CUSTOM_ITEM_PREFIX}${customItem._id.toString()}`,
			});
		}

		const focused = interaction.options
			.getFocused()
			.toLocaleLowerCase();
		const filtered = choices
			.filter((choice) =>
				choice.name.toLocaleLowerCase().includes(focused),
			)
			.toSorted((left, right) =>
				left.name.localeCompare(right.name),
			)
			.slice(0, 25);
		await interaction.respond(filtered);
	} catch (error: unknown) {
		console.error(
			"Failed to autocomplete item inventory:",
			error,
		);
		await interaction.respond([]);
	}
}

export async function execute(
	interaction: ChatInputCommandInteraction,
): Promise<void> {
	const selectedItem = interaction.options.getString("item", true);

	if (selectedItem.startsWith(CUSTOM_ITEM_PREFIX)) {
		const itemId = selectedItem.slice(CUSTOM_ITEM_PREFIX.length);
		if (!mongoose.isValidObjectId(itemId)) {
			await interaction.reply({
				content:
					"That customizable item selection is invalid.",
				flags: [MessageFlags.Ephemeral],
			});
			return;
		}

		await confirmAndUseItem(
			interaction,
			new mongoose.Types.ObjectId(itemId),
		);
		return;
	}

	await confirmAndUseItem(interaction, selectedItem);
}
