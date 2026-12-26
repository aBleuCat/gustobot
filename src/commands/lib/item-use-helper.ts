import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	ComponentType,
	ContainerBuilder,
	MessageFlags,
	TextDisplayBuilder,
	type ButtonInteraction,
	type ChatInputCommandInteraction,
} from "discord.js";
import mongoose from "mongoose";
import {
	allItems,
	getItemEmojiText,
	type ItemCheckInput,
	type ItemEffectInput,
} from "../../data/items.js";
import { UserItems, type IUserItems } from "../../lib/models.js";

type RegisteredItem = (typeof allItems)[keyof typeof allItems];
type ItemInput = Record<ItemCheckInput | ItemEffectInput, unknown>;
type BackFunction = (
	interaction: ChatInputCommandInteraction,
) => void | Promise<void>;
type ItemUseOptions = {
	isComponentsV2?: boolean;
	isEphemeral?: boolean;
};
type CustomizableItem = {
	name: string;
	customId: number;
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
	const resolvedTarget = resolveItemDefinition(
		inventory ?? undefined,
		target,
	);
	if (typeof resolvedTarget === "string") return resolvedTarget;

	const { item, itemId, customItem } = resolvedTarget;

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
		return `You do not have any ${await getItemEmojiText(itemConfig.slug)}${itemConfig.name} to use.`;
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

function resolveItemDefinition(
	inventory: IUserItems | undefined,
	target: string | mongoose.Types.ObjectId,
):
	| string
	| {
			item: RegisteredItem | undefined;
			itemId?: mongoose.Types.ObjectId;
			customItem?: CustomizableItem;
	  } {
	if (!(target instanceof mongoose.Types.ObjectId)) {
		return { item: findRegisteredItem(target) };
	}

	const customItem = inventory?.customizableItems.find(
		(candidate) => candidate._id.equals(target),
	);
	if (!customItem) {
		return "That customizable item is no longer in your inventory.";
	}

	return {
		item: findRegisteredItem(customItem.name),
		itemId: target,
		customItem,
	};
}

async function reply(
	interaction: ChatInputCommandInteraction,
	content: string,
	isComponentsV2: boolean,
	isEphemeral: boolean,
): Promise<void> {
	if (isComponentsV2) {
		const options = {
			components: [
				new ContainerBuilder().addTextDisplayComponents(
					new TextDisplayBuilder().setContent(content),
				),
			],
			allowedMentions: { parse: [] },
		};
		if (interaction.deferred || interaction.replied) {
			await interaction.editReply(options);
		} else if (isEphemeral) {
			await interaction.reply({
				...options,
				flags: [
					MessageFlags.Ephemeral,
					MessageFlags.IsComponentsV2,
				],
			});
		} else {
			await interaction.reply({
				...options,
				flags: [MessageFlags.IsComponentsV2],
			});
		}

		return;
	}

	if (interaction.deferred || interaction.replied) {
		await interaction.editReply({ content, components: [] });
	} else {
		await interaction.reply({
			content,
			...(isEphemeral && {
				flags: [MessageFlags.Ephemeral],
			}),
		});
	}
}

async function confirmationText(
	item: RegisteredItem,
	count: number,
	customItem?: {
		name: string;
		customId: number;
		data: Map<string, number>;
	},
): Promise<string> {
	const { config: itemConfig } = item;
	const emoji = await getItemEmojiText(itemConfig.slug);
	const itemName = customItem
		? `${itemConfig.name} (#${customItem.customId.toString(16)})`
		: itemConfig.name;
	const lines = [
		`Are you sure you want to use ${emoji} **${itemName}**?`,
		`*${itemConfig.description}*`,
		`You have ${count} of this item.`,
		...(itemConfig.consumable
			? ["One will be consumed when used."]
			: []),
	];

	if (customItem) {
		for (const prop of itemConfig.visibleProps(customItem.data)) {
			lines.push(
				`- ${itemConfig.customDataKeyName?.(prop) ?? prop}: ${customItem.data.get(prop) ?? "—"}`,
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
	options: ItemUseOptions = {},
): Promise<void> {
	const isComponentsV2 = options.isComponentsV2 ?? false;
	const isEphemeral = options.isEphemeral ?? true;
	const userId = interaction.user.id;
	const itemContext = await resolveItemTarget(userId, target);
	if (typeof itemContext === "string") {
		await reply(
			interaction,
			itemContext,
			isComponentsV2,
			isEphemeral,
		);
		return;
	}

	const { item, itemId, customItem, count, lastUsed } = itemContext;
	const { config: itemConfig } = item;

	const itemInput: ItemInput = {
		userId,
		guildId: interaction.guildId,
		customData: customItem
			? itemDataToRecord(customItem.data)
			: {},
		lastUse: Temporal.Instant.fromEpochMilliseconds(
			lastUsed?.getTime() ?? 0,
		),
	};

	const usable = await item.isUsable(itemInput);
	if (!usable.value) {
		await reply(
			interaction,
			usable.reason,
			isComponentsV2,
			isEphemeral,
		);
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

	if (isComponentsV2) {
		const messageOptions = {
			components: [
				new ContainerBuilder()
					.addTextDisplayComponents(
						new TextDisplayBuilder().setContent(content),
					)
					.addActionRowComponents(row),
			],
			allowedMentions: { parse: [] },
		};
		if (interaction.deferred || interaction.replied) {
			await interaction.editReply(messageOptions);
		} else if (isEphemeral) {
			await interaction.reply({
				...messageOptions,
				flags: [
					MessageFlags.Ephemeral,
					MessageFlags.IsComponentsV2,
				],
			});
		} else {
			await interaction.reply({
				...messageOptions,
				flags: [MessageFlags.IsComponentsV2],
			});
		}
	} else if (interaction.deferred || interaction.replied) {
		await interaction.editReply({ content, components: [row] });
	} else {
		await interaction.reply({
			content,
			components: [row],
			flags: isEphemeral ? [MessageFlags.Ephemeral] : [],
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
						await reply(
							interaction,
							"Item use cancelled.",
							isComponentsV2,
							isEphemeral,
						);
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
							guildId: interaction.guildId,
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
					await reply(
						interaction,
						"Item use failed. Please check your inventory before trying again.",
						isComponentsV2,
						isEphemeral,
					);
					return;
				} finally {
					await session.endSession();
				}

				if (result?.value === "used") {
					await reply(
						interaction,
						result.message,
						isComponentsV2,
						isEphemeral,
					);
				} else if (result?.value === "unusable") {
					await reply(
						interaction,
						result.reason,
						isComponentsV2,
						isEphemeral,
					);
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
				void reply(
					interaction,
					"The item-use action could not be completed. Please try again.",
					isComponentsV2,
					isEphemeral,
				).catch((replyError: unknown) => {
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
			void reply(
				interaction,
				"The item use confirmation expired.",
				isComponentsV2,
				isEphemeral,
			).catch((error: unknown) => {
				console.error(
					"Failed to expire item use confirmation:",
					error,
				);
			});
		}
	});
}
