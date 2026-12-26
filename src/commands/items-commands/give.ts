import mongoose from "mongoose";
import {
	MessageFlags,
	SlashCommandSubcommandBuilder,
	type AutocompleteInteraction,
	type ChatInputCommandInteraction,
} from "discord.js";
import {
	allItems,
	getItemEmojiText,
	itemName,
} from "../../data/items.js";
import { UserItems } from "../../lib/models.js";

const CUSTOM_ITEM_PREFIX = "custom:";
const BASIC_ITEM_PREFIX = "basic:";

class ItemTransferError extends Error {}

function findCustomItemDefinition(name: string) {
	return Object.values(allItems).find(
		(item) =>
			item.config.customizable &&
			[item.config.name, item.config.slug].includes(name),
	);
}

export const data = new SlashCommandSubcommandBuilder()
	.setName("give")
	.setDescription("Give an item from your inventory to a user")
	.addUserOption((option) =>
		option
			.setName("recipient")
			.setDescription("Who should receive the item")
			.setRequired(true),
	)
	.addStringOption((option) =>
		option
			.setName("item")
			.setDescription("The item you want to give")
			.setRequired(true)
			.setAutocomplete(true),
	)
	.addIntegerOption((option) =>
		option
			.setName("amount")
			.setDescription("How many basic items to give")
			.setMinValue(1)
			.setMaxValue(1000)
			.setRequired(false),
	)
	.addBooleanOption((option) =>
		option
			.setName("ephemeral")
			.setDescription("Only show this item transfer to you")
			.setRequired(false),
	);

export async function autocomplete(
	interaction: AutocompleteInteraction,
): Promise<void> {
	try {
		const inventory = await UserItems.findOne({
			userId: interaction.user.id,
		});
		const basicChoices = await Promise.all(
			[...(inventory?.basicItems ?? [])]
				.filter(
					([slug, count]) =>
						count > 0 &&
						slug.length <= 94 &&
						Object.values(allItems).every(
							(item) =>
								item.config.slug !== slug ||
								!item.config.customizable,
						),
				)
				.map(async ([slug, count]) => ({
					name: `${await getItemEmojiText(slug)}${itemName(slug)} (${count}x)`.slice(
						0,
						100,
					),
					value: `${BASIC_ITEM_PREFIX}${slug}`,
				})),
		);
		const customChoices = await Promise.all(
			(inventory?.customizableItems ?? []).map(
				async (customItem) => {
					const item = findCustomItemDefinition(
						customItem.name,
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
		const choices = [
			...basicChoices,
			...customChoices.filter(
				(choice): choice is { name: string; value: string } =>
					choice !== undefined,
			),
		];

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
	const recipient = interaction.options.getUser("recipient", true);
	const selection = interaction.options.getString("item", true);
	const amount = interaction.options.getInteger("amount") ?? 1;
	const isEphemeral =
		interaction.options.getBoolean("ephemeral") ?? false;
	if (recipient.id === interaction.user.id) {
		await interaction.reply({
			content: "You cannot give an item to yourself.",
			...(isEphemeral && {
				flags: [MessageFlags.Ephemeral],
			}),
		});
		return;
	}

	if (
		!Number.isSafeInteger(amount) ||
		amount < 1 ||
		amount > 1000
	) {
		await interaction.reply({
			content: "The amount must be between 1 and 1000.",
			...(isEphemeral && {
				flags: [MessageFlags.Ephemeral],
			}),
		});
		return;
	}

	let itemSelection:
		| { type: "custom"; id: string }
		| { type: "basic"; slug: string };
	if (selection.startsWith(CUSTOM_ITEM_PREFIX)) {
		const id = selection.slice(CUSTOM_ITEM_PREFIX.length);
		if (!mongoose.isValidObjectId(id)) {
			await interaction.reply({
				content:
					"That customizable item selection is invalid.",
				...(isEphemeral && {
					flags: [MessageFlags.Ephemeral],
				}),
			});
			return;
		}

		if (amount !== 1) {
			await interaction.reply({
				content:
					"You only use the amount field for basic items.",
				...(isEphemeral && {
					flags: [MessageFlags.Ephemeral],
				}),
			});
			return;
		}

		itemSelection = { type: "custom", id };
	} else if (selection.startsWith(BASIC_ITEM_PREFIX)) {
		const slug = selection.slice(BASIC_ITEM_PREFIX.length);
		const hasValidSlug = [...slug].every(
			(character) =>
				(character >= "a" && character <= "z") ||
				(character >= "A" && character <= "Z") ||
				(character >= "0" && character <= "9") ||
				character === "_" ||
				character === "-",
		);
		if (!hasValidSlug || slug.length > 94) {
			await interaction.reply({
				content: "That item selection is invalid.",
				...(isEphemeral && {
					flags: [MessageFlags.Ephemeral],
				}),
			});
			return;
		}

		itemSelection = { type: "basic", slug };
	} else {
		await interaction.reply({
			content: "That item selection is invalid.",
			...(isEphemeral && {
				flags: [MessageFlags.Ephemeral],
			}),
		});
		return;
	}

	if (isEphemeral) {
		await interaction.deferReply({
			flags: [MessageFlags.Ephemeral],
		});
	} else {
		await interaction.deferReply();
	}

	let session: mongoose.ClientSession | undefined;
	let transferredItemName =
		itemSelection.type === "basic"
			? itemName(itemSelection.slug)
			: "customizable item";
	let transferredItemSlug =
		itemSelection.type === "basic"
			? itemSelection.slug
			: undefined;
	let transferredPublicId: number | undefined;
	try {
		session = await mongoose.startSession();
		const activeSession = session;
		await activeSession.withTransaction(async () => {
			if (itemSelection.type === "custom") {
				const id = new mongoose.Types.ObjectId(
					itemSelection.id,
				);
				const source = await UserItems.findOne({
					userId: interaction.user.id,
				}).session(activeSession);
				const customItem = source?.customizableItems.find(
					(candidate) => candidate._id.equals(id),
				);
				if (!customItem) {
					throw new ItemTransferError(
						"That customizable item is no longer in your inventory.",
					);
				}

				const itemDefinition = findCustomItemDefinition(
					customItem.name,
				);
				if (!itemDefinition) {
					throw new ItemTransferError(
						"That item no longer has a registered definition and cannot be given.",
					);
				}

				transferredItemName = itemDefinition.config.name;
				transferredItemSlug = itemDefinition.config.slug;
				transferredPublicId = customItem.customId;

				const itemData = {
					name: customItem.name,
					customId: customItem.customId,
					data: Object.fromEntries(customItem.data),
					origin: interaction.user.id,
					originTime: new Date(),
					...(customItem.lastUsed && {
						lastUsed: customItem.lastUsed,
					}),
				};
				const removed = await UserItems.updateOne(
					{
						userId: interaction.user.id,
						"customizableItems._id": id,
					},
					{ $pull: { customizableItems: { _id: id } } },
					{ session: activeSession },
				);
				if (removed.modifiedCount !== 1) {
					throw new ItemTransferError(
						"That item changed before it could be given. Please try again.",
					);
				}

				await UserItems.updateOne(
					{ userId: recipient.id },
					{ $push: { customizableItems: itemData } },
					{
						upsert: true,
						setDefaultsOnInsert: true,
						session: activeSession,
					},
				);
				return;
			}

			const itemPath = `basicItems.${itemSelection.slug}`;
			const removed = await UserItems.updateOne(
				{
					userId: interaction.user.id,
					[itemPath]: { $gte: amount },
				},
				{ $inc: { [itemPath]: -amount } },
				{ session: activeSession },
			);
			if (removed.matchedCount !== 1) {
				const itemEmoji = await getItemEmojiText(
					itemSelection.slug,
				);
				throw new ItemTransferError(
					`You do not have ${amount} ${itemEmoji}${itemName(itemSelection.slug)} to give.`,
				);
			}

			await UserItems.updateOne(
				{ userId: recipient.id },
				{ $inc: { [itemPath]: amount } },
				{
					upsert: true,
					setDefaultsOnInsert: true,
					session: activeSession,
				},
			);
		});
	} catch (error: unknown) {
		if (error instanceof ItemTransferError) {
			await interaction.editReply({ content: error.message });
			return;
		}

		console.error("Failed to transfer item:", error);
		await interaction.editReply({
			content:
				"The item could not be transferred. Please check your inventory and try again.",
		});
		return;
	} finally {
		if (session) await session.endSession();
	}

	const transferredItemLabel =
		transferredPublicId === undefined
			? `${transferredItemSlug ? await getItemEmojiText(transferredItemSlug) : ""}${transferredItemName}`
			: `${transferredItemSlug ? await getItemEmojiText(transferredItemSlug) : ""}${transferredItemName} (#${transferredPublicId.toString(16)})`;
	await interaction.editReply({
		content: `You gave ${amount} ${transferredItemLabel}${amount === 1 ? "" : "s"} to <@${recipient.id}>.`,
		allowedMentions: { users: [recipient.id] },
	});
}
