import mongoose from "mongoose";
import {
	MessageFlags,
	SlashCommandSubcommandBuilder,
	type AutocompleteInteraction,
	type ChatInputCommandInteraction,
} from "discord.js";
import { allItems, itemName } from "../../data/items.js";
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
	);

export async function autocomplete(
	interaction: AutocompleteInteraction,
): Promise<void> {
	try {
		const inventory = await UserItems.findOne({
			userId: interaction.user.id,
		});
		const choices: Array<{ name: string; value: string }> = [];

		for (const [slug, count] of inventory?.basicItems ?? []) {
			if (
				count < 1 ||
				slug.length > 94 ||
				Object.values(allItems).some(
					(item) =>
						item.config.slug === slug &&
						item.config.customizable,
				)
			) {
				continue;
			}

			choices.push({
				name: `${itemName(slug)} (x${count})`.slice(0, 100),
				value: `${BASIC_ITEM_PREFIX}${slug}`,
			});
		}

		for (const customItem of inventory?.customizableItems ?? []) {
			const item = findCustomItemDefinition(customItem.name);
			if (!item) continue;

			const visibleFields = item.config
				.visibleProps(customItem.data)
				.map(
					(prop) =>
						`${item.config.customDataKeyName(prop)}: ${customItem.data.get(prop) ?? "—"}`,
				)
				.join(", ");
			choices.push({
				name: `${item.config.name}${visibleFields ? ` — ${visibleFields}` : ""}`.slice(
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
	const recipient = interaction.options.getUser("recipient", true);
	const selection = interaction.options.getString("item", true);
	const amount = interaction.options.getInteger("amount") ?? 1;
	if (recipient.id === interaction.user.id) {
		await interaction.reply({
			content: "You cannot give an item to yourself.",
			flags: [MessageFlags.Ephemeral],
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
			flags: [MessageFlags.Ephemeral],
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
				flags: [MessageFlags.Ephemeral],
			});
			return;
		}

		if (amount !== 1) {
			await interaction.reply({
				content:
					"You only use the amount field for basic items.",
				flags: [MessageFlags.Ephemeral],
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
				flags: [MessageFlags.Ephemeral],
			});
			return;
		}

		itemSelection = { type: "basic", slug };
	} else {
		await interaction.reply({
			content: "That item selection is invalid.",
			flags: [MessageFlags.Ephemeral],
		});
		return;
	}

	await interaction.deferReply();
	let session: mongoose.ClientSession | undefined;
	let transferredItemName =
		itemSelection.type === "basic"
			? itemName(itemSelection.slug)
			: "customizable item";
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

				const itemData = {
					name: customItem.name,
					data: Object.fromEntries(customItem.data),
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
				throw new ItemTransferError(
					`You do not have ${amount} ${itemName(itemSelection.slug)} to give.`,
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

	await interaction.editReply({
		content: `You gave ${amount} ${transferredItemName}${amount === 1 ? "" : "s"} to <@${recipient.id}>.`,
		allowedMentions: { users: [recipient.id] },
	});
}
