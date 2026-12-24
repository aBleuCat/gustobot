import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	ComponentType,
	MessageFlags,
	type ButtonInteraction,
	type ChatInputCommandInteraction,
} from "discord.js";
import mongoose from "mongoose";
import {
	allItems,
	type ItemCheckInput,
	type ItemEffectInput,
} from "../../data/items.js";
import { getEmoji } from "../../lib/helpers/emoji-helpers.js";
import { UserItems } from "../../lib/models.js";

type RegisteredItem = (typeof allItems)[keyof typeof allItems];
type ItemInput = Record<ItemCheckInput | ItemEffectInput, unknown>;
type BackFunction = (
	interaction: ChatInputCommandInteraction,
) => void | Promise<void>;
type CustomizableItem = {
	name: string;
	lastUsed?: Date;
	data: Map<string, number>;
};

const ITEM_USE_TIMEOUT_MS = 60_000;

function findRegisteredItem(name: string) {
	return Object.entries(allItems).find(([key, item]) =>
		[key, item.config.slug, item.config.name].includes(name),
	)?.[1];
}

function itemDataToRecord(
	data: Map<string, number>,
): Record<string, number> {
	return Object.fromEntries(data);
}

async function resolveItemTarget(
	userId: string,
	target: string | mongoose.Types.ObjectId,
): Promise<
	| string
	| {
			item: RegisteredItem;
			itemId?: mongoose.Types.ObjectId;
			customItem?: CustomizableItem;
			count: number;
			lastUsed?: Date;
	  }
> {
	const inventory = await UserItems.findOne({ userId });
	let item: RegisteredItem | undefined;
	let itemId: mongoose.Types.ObjectId | undefined;
	let customItem: CustomizableItem | undefined;

	if (target instanceof mongoose.Types.ObjectId) {
		itemId = target;
		customItem = inventory?.customizableItems.find((candidate) =>
			candidate._id.equals(target),
		);
		if (!customItem) {
			return "That customizable item is no longer in your inventory.";
		}

		item = findRegisteredItem(customItem.name);
	} else {
		item = findRegisteredItem(target);
	}

	if (!item) {
		return "That item is not registered or its customizable item definition could not be found.";
	}

	const { config: itemConfig } = item;
	if (!itemId && itemConfig.customizable) {
		return "Customizable items must be passed by their inventory subdocument ID.";
	}

	if (itemId && !itemConfig.customizable) {
		return "That inventory item is not a customizable item.";
	}

	const count = customItem
		? (inventory?.customizableItems.filter(
				(candidate) => candidate.name === customItem.name,
			).length ?? 0)
		: (inventory?.basicItems.get(itemConfig.slug) ?? 0);
	if (count === 0) {
		return `You do not have any ${itemConfig.name} to use.`;
	}

	const lastUsed =
		customItem?.lastUsed ??
		inventory?.basicItemLastUsed.get(itemConfig.slug);
	return {
		item,
		...(itemId && { itemId }),
		...(customItem && { customItem }),
		count,
		...(lastUsed && { lastUsed }),
	};
}

async function reply(
	interaction: ChatInputCommandInteraction,
	content: string,
): Promise<void> {
	if (interaction.deferred || interaction.replied) {
		await interaction.editReply({ content, components: [] });
	} else {
		await interaction.reply({
			content,
			flags: [MessageFlags.Ephemeral],
		});
	}
}

async function confirmationText(
	item: RegisteredItem,
	count: number,
	customItem?: {
		name: string;
		data: Map<string, number>;
	},
): Promise<string> {
	const { config: itemConfig } = item;
	const discordEmoji = itemConfig.emojiName
		? await getEmoji(itemConfig.emojiName)
		: "";
	const emoji = discordEmoji ? `${discordEmoji.toString()} ` : "";
	const lines = [
		`Are you sure you want to use ${emoji} **${itemConfig.name}**?`,
		`*${itemConfig.description}*`,
		`You have ${count} of this item.`,
		...(itemConfig.consumable
			? ["One will be consumed when used."]
			: []),
	];

	if (customItem) {
		for (const prop of itemConfig.visibleProps(customItem.data)) {
			lines.push(
				`- ${itemConfig.customDataKeyName(prop)}: ${customItem.data.get(prop) ?? "—"}`,
			);
		}
	}

	if (itemConfig.cooldown) {
		lines.push(
			`Cooldown: ${itemConfig.cooldown} second${itemConfig.cooldown === 1 ? "" : "s"}.`,
		);
	}

	if (itemConfig.effectsDuration) {
		lines.push(
			`Effect duration: ${itemConfig.effectsDuration} second${itemConfig.effectsDuration === 1 ? "" : "s"}.`,
		);
	}

	return lines.join("\n");
}

export async function confirmAndUseItem(
	interaction: ChatInputCommandInteraction,
	target: string | mongoose.Types.ObjectId,
	goBack?: BackFunction,
): Promise<void> {
	const userId = interaction.user.id;
	const itemContext = await resolveItemTarget(userId, target);
	if (typeof itemContext === "string") {
		await reply(interaction, itemContext);
		return;
	}

	const { item, itemId, customItem, count, lastUsed } = itemContext;
	const { config: itemConfig } = item;

	const itemInput: ItemInput = {
		userId,
		customData: customItem
			? itemDataToRecord(customItem.data)
			: {},
		lastUse: Temporal.Instant.fromEpochMilliseconds(
			lastUsed?.getTime() ?? 0,
		),
	};

	const usable = await item.isUsable(itemInput);
	if (!usable.value) {
		await reply(interaction, usable.reason);
		return;
	}

	const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
		new ButtonBuilder()
			.setCustomId("item_use_confirm")
			.setLabel("Use item")
			.setStyle(ButtonStyle.Success),
		new ButtonBuilder()
			.setCustomId("item_use_cancel")
			.setLabel("Cancel")
			.setStyle(ButtonStyle.Secondary),
	);
	const content = await confirmationText(item, count, customItem);

	if (interaction.deferred || interaction.replied) {
		await interaction.editReply({ content, components: [row] });
	} else {
		await interaction.reply({
			content,
			components: [row],
			flags: [MessageFlags.Ephemeral],
		});
	}

	const message = await interaction.fetchReply();
	const collector = message.createMessageComponentCollector({
		componentType: ComponentType.Button,
		time: ITEM_USE_TIMEOUT_MS,
	});

	collector.on(
		"collect",
		(buttonInteraction: ButtonInteraction) => {
			void (async () => {
				if (buttonInteraction.user.id !== userId) {
					await buttonInteraction.reply({
						content:
							"Only the person who started this item use can respond.",
						flags: [MessageFlags.Ephemeral],
					});
					return;
				}

				if (
					!["item_use_confirm", "item_use_cancel"].includes(
						buttonInteraction.customId,
					)
				) {
					await buttonInteraction.deferUpdate();
					return;
				}

				collector.stop(buttonInteraction.customId);
				await buttonInteraction.deferUpdate();

				if (
					buttonInteraction.customId === "item_use_cancel"
				) {
					if (goBack) {
						await goBack(interaction);
					} else {
						await interaction.editReply({
							content: "Item use cancelled.",
							components: [],
						});
					}

					return;
				}

				const session = await mongoose.startSession();
				let result:
					| { value: "used"; message: string }
					| { value: "unusable"; reason: string }
					| undefined;
				try {
					await session.withTransaction(async () => {
						const currentInventory =
							await UserItems.findOne({
								userId,
							}).session(session);
						const currentCustomItem = itemId
							? currentInventory?.customizableItems.find(
									(candidate) =>
										candidate._id.equals(itemId),
								)
							: undefined;
						if (itemId && !currentCustomItem) {
							result = {
								value: "unusable",
								reason: "That customizable item is no longer in your inventory.",
							};
							return;
						}

						if (
							!itemId &&
							(currentInventory?.basicItems.get(
								itemConfig.slug,
							) ?? 0) < 1
						) {
							result = {
								value: "unusable",
								reason: `You do not have any ${itemConfig.name} to use.`,
							};
							return;
						}

						const currentInput: ItemInput = {
							userId,
							customData: currentCustomItem
								? itemDataToRecord(
										currentCustomItem.data,
									)
								: {},
							lastUse:
								Temporal.Instant.fromEpochMilliseconds(
									currentCustomItem?.lastUsed?.getTime() ??
										currentInventory?.basicItemLastUsed
											.get(itemConfig.slug)
											?.getTime() ??
										0,
								),
						};
						const recheck = await item.isUsable(
							currentInput,
							session,
						);
						if (!recheck.value) {
							result = {
								value: "unusable",
								reason: recheck.reason,
							};
							return;
						}

						result = {
							value: "used",
							message: await item.use(
								currentInput,
								itemId,
								session,
							),
						};
					});
				} catch (error: unknown) {
					console.error("Failed to use item:", error);
					await interaction.editReply({
						content:
							"Item use failed. Please check your inventory before trying again.",
						components: [],
					});
					return;
				} finally {
					await session.endSession();
				}

				if (result?.value === "used") {
					await interaction.editReply({
						content: result.message,
						components: [],
					});
				} else if (result?.value === "unusable") {
					await interaction.editReply({
						content: result.reason,
						components: [],
					});
				} else {
					throw new Error(
						"Item use transaction completed without a result.",
					);
				}
			})().catch((error: unknown) => {
				console.error(
					"Failed to handle item use confirmation:",
					error,
				);
				void interaction
					.editReply({
						content:
							"The item-use action could not be completed. Please try again.",
						components: [],
					})
					.catch((replyError: unknown) => {
						console.error(
							"Failed to report the item-use error:",
							replyError,
						);
					});
			});
		},
	);

	collector.on("end", (_, reason) => {
		if (reason === "time") {
			void interaction
				.editReply({
					content: "The item use confirmation expired.",
					components: [],
				})
				.catch((error: unknown) => {
					console.error(
						"Failed to expire item use confirmation:",
						error,
					);
				});
		}
	});
}
