import {
	MessageFlags,
	SlashCommandSubcommandBuilder,
	type AutocompleteInteraction,
	type ChatInputCommandInteraction,
} from "discord.js";
import mongoose from "mongoose";
import { allItems, getItemEmojiText } from "../../data/items.js";
import { UserItems } from "../../lib/models.js";
import { confirmAndUseItem } from "../lib/item-use-helper.js";

const CUSTOM_ITEM_PREFIX = "custom:";

export const data = new SlashCommandSubcommandBuilder()
	.setName("use")
	.setDescription("You should probably use /items inventory instead")
	.addStringOption((option) =>
		option
			.setName("item")
			.setDescription("The item you want to use")
			.setRequired(true)
			.setAutocomplete(true),
	)
	.addBooleanOption((option) =>
		option
			.setName("ephemeral")
			.setDescription("Only show this item use to you")
			.setRequired(false),
	);

export async function autocomplete(
	interaction: AutocompleteInteraction,
): Promise<void> {
	try {
		const inventory = await UserItems.findOne({
			userId: interaction.user.id,
		});
		const registeredItems = Object.values(allItems);
		const basicChoices = await Promise.all(
			[...(inventory?.basicItems ?? [])]
				.filter(([, count]) => count > 0)
				.map(async ([slug, count]) => {
					const item = registeredItems.find(
						(candidate) =>
							candidate.config.slug === slug &&
							!candidate.config.customizable,
					);
					if (!item) return undefined;

					return {
						name: `${await getItemEmojiText(slug)}${item.config.name} (${count}x)`.slice(
							0,
							100,
						),
						value: slug,
					};
				}),
		);
		const customChoices = await Promise.all(
			(inventory?.customizableItems ?? []).map(
				async (customItem) => {
					const item = registeredItems.find(
						(candidate) =>
							candidate.config.customizable &&
							[
								candidate.config.name,
								candidate.config.slug,
							].includes(customItem.name),
					);
					if (!item) return undefined;

					const emojiPrefix = await getItemEmojiText(
						item.config.slug,
					);
					const publicId = ` (#${customItem.customId.toString(16)})`;
					return {
						name: `${emojiPrefix}${item.config.name.slice(0, 100 - publicId.length - emojiPrefix.length)}${publicId}`,
						value: `${CUSTOM_ITEM_PREFIX}${customItem._id.toString()}`,
					};
				},
			),
		);
		const choices = [...basicChoices, ...customChoices].filter(
			(choice): choice is { name: string; value: string } =>
				choice !== undefined,
		);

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
	const isEphemeral =
		interaction.options.getBoolean("ephemeral") ?? true;

	if (selectedItem.startsWith(CUSTOM_ITEM_PREFIX)) {
		const itemId = selectedItem.slice(CUSTOM_ITEM_PREFIX.length);
		if (!mongoose.isValidObjectId(itemId)) {
			await interaction.reply({
				content:
					"That customizable item selection is invalid.",
				...(isEphemeral && {
					flags: [MessageFlags.Ephemeral],
				}),
			});
			return;
		}

		await interaction.deferReply({
			flags: isEphemeral ? [MessageFlags.Ephemeral] : [],
		});
		await confirmAndUseItem(
			interaction,
			new mongoose.Types.ObjectId(itemId),
			undefined,
			{ isEphemeral },
		);
		return;
	}

	await interaction.deferReply({
		flags: isEphemeral ? [MessageFlags.Ephemeral] : [],
	});
	await confirmAndUseItem(interaction, selectedItem, undefined, {
		isEphemeral,
	});
}
