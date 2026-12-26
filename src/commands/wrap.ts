import mongoose from "mongoose";
import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	ContainerBuilder,
	DiscordjsError,
	ModalBuilder,
	MessageFlags,
	SlashCommandBuilder,
	StringSelectMenuBuilder,
	TextInputBuilder,
	TextInputStyle,
	TextDisplayBuilder,
	type ButtonInteraction,
	type ChatInputCommandInteraction,
	type ModalSubmitInteraction,
	type StringSelectMenuInteraction,
} from "discord.js";
import { getItemEmojiText, gift, itemName } from "../data/items.js";
import {
	nextCustomItemId,
	UserHorses,
	UserItems,
} from "../lib/models.js";
import { horseName } from "../lib/helpers/horse-funcs.js";
import { immutConfig } from "../lib/config.js";

type WrapOption = {
	slug: string;
	label: string;
	description: string;
};
type InventorySelection = {
	horseOptions: WrapOption[];
	itemOptions: WrapOption[];
	horsePages: WrapOption[][];
	itemPages: WrapOption[][];
	horsePage: number;
	itemPage: number;
	selectedHorse: string | undefined;
	selectedItem: string | undefined;
	horses: Map<string, number>;
	items: Map<string, number>;
};

const OPTIONS_PER_PAGE = 25;
const WRAP_TIMEOUT_MS = 10 * immutConfig.MINUTE_MS;

function chunkOptions(options: WrapOption[]): WrapOption[][] {
	const pages: WrapOption[][] = [];
	for (
		let index = 0;
		index < options.length;
		index += OPTIONS_PER_PAGE
	) {
		pages.push(options.slice(index, index + OPTIONS_PER_PAGE));
	}

	return pages.length > 0 ? pages : [[]];
}

async function makeInventoryOptions(
	inventory: Map<string, number>,
	nameFor: (slug: string) => string | Promise<string>,
): Promise<WrapOption[]> {
	const options = await Promise.all(
		[...inventory]
			.filter(
				([, count]) =>
					Number.isSafeInteger(count) && count > 0,
			)
			.map(async ([slug, count]) => {
				const label = await nameFor(slug);
				return {
					slug,
					label: label.slice(0, 100),
					description: `You have ${count}`.slice(0, 100),
				};
			}),
	);
	options.sort((left, right) =>
		left.label.localeCompare(right.label),
	);

	return options;
}

function buildSelectRow(
	customId: string,
	placeholder: string,
	pages: WrapOption[][],
	pageIndex: number,
	selectedSlug?: string,
): ActionRowBuilder<StringSelectMenuBuilder> {
	const options = pages[pageIndex] ?? [];
	const menu = new StringSelectMenuBuilder()
		.setCustomId(customId)
		.setPlaceholder(
			`${placeholder} (${pageIndex + 1}/${pages.length})`,
		)
		.setMinValues(0)
		.setMaxValues(1)
		.setDisabled(options.length === 0);

	if (options.length === 0) {
		menu.addOptions({
			label: `No ${placeholder.toLocaleLowerCase()} available`,
			value: "none",
		});
	} else {
		menu.addOptions(
			...options.map((option, index) => ({
				label: option.label,
				description: option.description,
				value: String(index),
				default: option.slug === selectedSlug,
			})),
		);
	}

	return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
		menu,
	);
}

function buildPanel(state: InventorySelection): ContainerBuilder {
	const itemLabel = (slug: string) =>
		state.itemOptions.find((option) => option.slug === slug)
			?.label ?? itemName(slug);
	const summary = [
		`**Selected horse:** ${state.selectedHorse ? horseName(state.selectedHorse) : "None"}`,
		`**Selected item:** ${state.selectedItem ? itemLabel(state.selectedItem) : "None"}`,
		"",
		"## Gift contents",
		"**Horses**",
		...Array.from(
			state.horses,
			([slug, quantity]) => `${quantity} ${horseName(slug)}`,
		),
		...(state.horses.size === 0 ? ["None"] : []),
		"**Basic items**",
		...Array.from(
			state.items,
			([slug, quantity]) => `${quantity}x ${itemLabel(slug)}`,
		),
		...(state.items.size === 0 ? ["None"] : []),
	];
	const summaryText = summary.join("\n");
	const visibleSummary =
		summaryText.length > 3500
			? `${summaryText.slice(0, 3470)}\n…more contents selected`
			: summaryText;

	const navigation =
		new ActionRowBuilder<ButtonBuilder>().addComponents(
			new ButtonBuilder()
				.setCustomId("wrap:horse:previous")
				.setLabel("Horses previous")
				.setStyle(ButtonStyle.Secondary)
				.setDisabled(state.horsePage === 0),
			new ButtonBuilder()
				.setCustomId("wrap:horse:next")
				.setLabel("Horses next")
				.setStyle(ButtonStyle.Secondary)
				.setDisabled(
					state.horsePage >= state.horsePages.length - 1,
				),
			new ButtonBuilder()
				.setCustomId("wrap:item:previous")
				.setLabel("Items previous")
				.setStyle(ButtonStyle.Secondary)
				.setDisabled(state.itemPage === 0),
			new ButtonBuilder()
				.setCustomId("wrap:item:next")
				.setLabel("Items next")
				.setStyle(ButtonStyle.Secondary)
				.setDisabled(
					state.itemPage >= state.itemPages.length - 1,
				),
		);
	const addActions =
		new ActionRowBuilder<ButtonBuilder>().addComponents(
			new ButtonBuilder()
				.setCustomId("wrap:add-horse")
				.setLabel("Add horse")
				.setStyle(ButtonStyle.Primary)
				.setDisabled(!state.selectedHorse),
			new ButtonBuilder()
				.setCustomId("wrap:add-item")
				.setLabel("Add item")
				.setStyle(ButtonStyle.Primary)
				.setDisabled(!state.selectedItem),
		);
	const actions =
		new ActionRowBuilder<ButtonBuilder>().addComponents(
			new ButtonBuilder()
				.setCustomId("wrap:confirm")
				.setLabel("Wrap gift")
				.setStyle(ButtonStyle.Success)
				.setDisabled(
					state.horses.size + state.items.size === 0,
				),
			new ButtonBuilder()
				.setCustomId("wrap:cancel")
				.setLabel("Cancel")
				.setStyle(ButtonStyle.Danger),
		);

	return new ContainerBuilder()
		.addTextDisplayComponents(
			new TextDisplayBuilder().setContent(
				"# Wrap a gift\nChoose a horse or basic item, then press its Add button to enter a quantity.",
			),
		)
		.addTextDisplayComponents(
			new TextDisplayBuilder().setContent("## Horses"),
		)
		.addActionRowComponents(
			buildSelectRow(
				"wrap:horses",
				"Choose a horse",
				state.horsePages,
				state.horsePage,
				state.selectedHorse,
			),
		)
		.addTextDisplayComponents(
			new TextDisplayBuilder().setContent("## Basic items"),
		)
		.addActionRowComponents(
			buildSelectRow(
				"wrap:items",
				"Choose a basic item",
				state.itemPages,
				state.itemPage,
				state.selectedItem,
			),
		)
		.addActionRowComponents(navigation)
		.addActionRowComponents(addActions)
		.addTextDisplayComponents(
			new TextDisplayBuilder().setContent(visibleSummary),
		)
		.addActionRowComponents(actions);
}

function statusPanel(content: string): ContainerBuilder {
	return new ContainerBuilder().addTextDisplayComponents(
		new TextDisplayBuilder().setContent(content),
	);
}

async function requestQuantity(
	interaction: ButtonInteraction,
	itemName: string,
	remaining: number,
): Promise<ModalSubmitInteraction | undefined> {
	const modalId = `wrap:quantity:${interaction.id}`;
	const quantityInput = new TextInputBuilder()
		.setCustomId("quantity")
		.setLabel(`Quantity (you have ${remaining})`.slice(0, 45))
		.setStyle(TextInputStyle.Short)
		.setPlaceholder("Enter a whole number")
		.setRequired(true)
		.setMaxLength(16);
	const modal = new ModalBuilder()
		.setCustomId(modalId)
		.setTitle(`Add ${itemName}`.slice(0, 45))
		.addComponents(
			new ActionRowBuilder<TextInputBuilder>().addComponents(
				quantityInput,
			),
		);

	await interaction.showModal(modal);
	try {
		return await interaction.awaitModalSubmit({
			time: WRAP_TIMEOUT_MS,
			filter: (submission) =>
				submission.customId === modalId &&
				submission.user.id === interaction.user.id,
		});
	} catch (error: unknown) {
		if (
			error instanceof DiscordjsError &&
			error.code === "InteractionCollectorError" &&
			error.message.endsWith("reason: time")
		) {
			return undefined;
		}

		throw error;
	}
}

async function createGift(
	userId: string,
	horses: Map<string, number>,
	items: Map<string, number>,
): Promise<void> {
	const itemEmojiPrefixes = new Map(
		await Promise.all(
			items
				.keys()
				.toArray()
				.map(
					async (slug) =>
						[slug, await getItemEmojiText(slug)] as const,
				),
		),
	);
	const session = await mongoose.startSession();
	try {
		await session.withTransaction(async () => {
			const horseInventory =
				horses.size > 0
					? await UserHorses.findOne({ userId }).session(
							session,
						)
					: undefined;
			const itemInventory = await UserItems.findOne({
				userId,
			}).session(session);

			for (const [slug, quantity] of horses) {
				if (
					(horseInventory?.horses.get(slug) ?? 0) < quantity
				) {
					throw new Error(
						`You no longer have ${quantity} ${horseName(slug)}.`,
					);
				}
			}

			for (const [slug, quantity] of items) {
				if (
					(itemInventory?.basicItems.get(slug) ?? 0) <
					quantity
				) {
					const emoji = itemEmojiPrefixes.get(slug) ?? "";
					throw new Error(
						`You no longer have ${quantity} ${emoji}${itemName(slug)}.`,
					);
				}
			}

			if (horses.size > 0) {
				const filter: Record<string, unknown> = { userId };
				const increments: Record<string, number> = {};
				for (const [slug, quantity] of horses) {
					filter[`horses.${slug}`] = { $gte: quantity };
					increments[`horses.${slug}`] = -quantity;
				}

				const result = await UserHorses.updateOne(
					filter,
					{ $inc: increments },
					{ session },
				);
				if (result.matchedCount !== 1) {
					throw new Error(
						"Your horse inventory changed before the gift could be wrapped.",
					);
				}
			}

			const giftContents: Record<string, number> = {};
			for (const [slug, quantity] of horses) {
				giftContents[`horse_${slug}`] = quantity;
			}

			const increments: Record<string, number> = {};
			for (const [slug, quantity] of items) {
				giftContents[`item_${slug}`] = quantity;
				increments[`basicItems.${slug}`] = -quantity;
			}

			const itemFilter: Record<string, unknown> = { userId };
			for (const [slug, quantity] of items) {
				itemFilter[`basicItems.${slug}`] = { $gte: quantity };
			}

			const wrappedGift = {
				name: gift.config.slug,
				customId: await nextCustomItemId(session),
				originTime: new Date(),
				data: giftContents,
			};
			const result = await UserItems.updateOne(
				itemFilter,
				Object.keys(increments).length > 0
					? {
							$inc: increments,
							$push: {
								customizableItems: wrappedGift,
							},
						}
					: { $push: { customizableItems: wrappedGift } },
				{
					session,
					...(items.size === 0 && {
						upsert: true,
						setDefaultsOnInsert: true,
					}),
				},
			);
			if (result.matchedCount !== 1 && items.size > 0) {
				throw new Error(
					"Your item inventory changed before the gift could be wrapped.",
				);
			}
		});
	} finally {
		await session.endSession();
	}
}

async function addSelectedInventory(
	interaction: ButtonInteraction,
	commandInteraction: ChatInputCommandInteraction,
	state: InventorySelection,
	category: "horse" | "item",
	inventory: Map<string, number>,
): Promise<void> {
	const selectedSlug =
		category === "horse"
			? state.selectedHorse
			: state.selectedItem;
	if (!selectedSlug) {
		await interaction.reply({
			content: `Select a ${category} first.`,
			flags: [MessageFlags.Ephemeral],
		});
		return;
	}

	const contents =
		category === "horse" ? state.horses : state.items;
	const remaining =
		(inventory.get(selectedSlug) ?? 0) -
		(contents.get(selectedSlug) ?? 0);
	if (remaining < 1) {
		const itemEmoji =
			category === "item"
				? await getItemEmojiText(selectedSlug)
				: "";
		await interaction.reply({
			content: `You have no more ${itemEmoji}${category === "horse" ? horseName(selectedSlug) : itemName(selectedSlug)} available to add.`,
			flags: [MessageFlags.Ephemeral],
		});
		return;
	}

	const name =
		category === "horse"
			? horseName(selectedSlug)
			: `${await getItemEmojiText(selectedSlug)}${itemName(selectedSlug)}`;
	const submission = await requestQuantity(
		interaction,
		name,
		remaining,
	);
	if (!submission) return;

	const quantity = Number(
		submission.fields.getTextInputValue("quantity").trim(),
	);
	if (!Number.isSafeInteger(quantity) || quantity < 1) {
		await submission.reply({
			content: "Enter a positive whole number.",
			flags: [MessageFlags.Ephemeral],
		});
		return;
	}

	if (quantity > remaining) {
		await submission.reply({
			content: `You only have ${remaining} ${name} available to add.`,
			flags: [MessageFlags.Ephemeral],
		});
		return;
	}

	contents.set(
		selectedSlug,
		(contents.get(selectedSlug) ?? 0) + quantity,
	);
	await submission.deferUpdate();
	await commandInteraction.editReply({
		components: [buildPanel(state)],
	});
}

const wrapCommand = {
	data: new SlashCommandBuilder()
		.setName("wrap")
		.setDescription("Wrap horses and basic items into a gift"),
	async execute(
		interaction: ChatInputCommandInteraction,
	): Promise<void> {
		const userId = interaction.user.id;
		await interaction.reply({
			components: [statusPanel("Loading your inventory…")],
			flags: [
				MessageFlags.Ephemeral,
				MessageFlags.IsComponentsV2,
			],
			allowedMentions: { parse: [] },
		});
		const inventories = await Promise.all([
			UserHorses.findOne({ userId }),
			UserItems.findOne({ userId }),
		]).catch(async (error: unknown) => {
			console.error("Failed to load wrap inventory:", error);
			await interaction.editReply({
				components: [
					statusPanel(
						"Could not load your inventory. Please try again.",
					),
				],
			});
			return undefined;
		});
		if (!inventories) return;
		const [horseInventory, itemInventory] = inventories;

		const horses = new Map(
			[...(horseInventory?.horses ?? [])].filter(
				([, count]) =>
					Number.isSafeInteger(count) && count > 0,
			),
		);
		const basicItems = new Map(
			[...(itemInventory?.basicItems ?? [])].filter(
				([, count]) =>
					Number.isSafeInteger(count) && count > 0,
			),
		);
		if (horses.size === 0 && basicItems.size === 0) {
			await interaction.editReply({
				components: [
					statusPanel(
						"You need at least one horse or basic item to wrap a gift.",
					),
				],
			});
			return;
		}

		const options = await Promise.all([
			makeInventoryOptions(horses, horseName),
			makeInventoryOptions(
				basicItems,
				async (slug) =>
					`${await getItemEmojiText(slug)}${itemName(slug)}`,
			),
		]).catch(async (error: unknown) => {
			console.error("Failed to prepare wrap options:", error);
			await interaction.editReply({
				components: [
					statusPanel(
						"Could not prepare your inventory. Please try again.",
					),
				],
			});
			return undefined;
		});
		if (!options) return;
		const [horseOptions, itemOptions] = options;

		const state: InventorySelection = {
			horseOptions,
			itemOptions,
			horsePages: chunkOptions(horseOptions),
			itemPages: chunkOptions(itemOptions),
			horsePage: 0,
			itemPage: 0,
			selectedHorse: undefined,
			selectedItem: undefined,
			horses: new Map(),
			items: new Map(),
		};

		await interaction.editReply({
			components: [buildPanel(state)],
		});
		const message = await interaction.fetchReply();
		const collector = message.createMessageComponentCollector({
			time: WRAP_TIMEOUT_MS,
		});

		collector.on("collect", (componentInteraction) => {
			void (async () => {
				if (componentInteraction.user.id !== userId) {
					await componentInteraction.reply({
						content:
							"Only the person who started this wrap can use these controls.",
						flags: [MessageFlags.Ephemeral],
					});
					return;
				}

				if (componentInteraction.isStringSelectMenu()) {
					const value = componentInteraction.values[0];
					if (
						componentInteraction.customId ===
						"wrap:horses"
					) {
						state.selectedHorse =
							value === undefined
								? undefined
								: state.horsePages[state.horsePage]?.[
										Number(value)
									]?.slug;
					} else if (
						componentInteraction.customId === "wrap:items"
					) {
						state.selectedItem =
							value === undefined
								? undefined
								: state.itemPages[state.itemPage]?.[
										Number(value)
									]?.slug;
					}

					await componentInteraction.update({
						components: [buildPanel(state)],
					});
					return;
				}

				if (!componentInteraction.isButton()) return;
				const { customId } = componentInteraction;
				switch (customId) {
					case "wrap:cancel": {
						collector.stop("cancelled");
						await componentInteraction.update({
							components: [
								statusPanel(
									"Gift wrapping cancelled.",
								),
							],
						});
						return;
					}

					case "wrap:horse:previous": {
						state.horsePage = Math.max(
							0,
							state.horsePage - 1,
						);
						break;
					}

					case "wrap:horse:next": {
						state.horsePage = Math.min(
							state.horsePages.length - 1,
							state.horsePage + 1,
						);
						break;
					}

					case "wrap:item:previous": {
						state.itemPage = Math.max(
							0,
							state.itemPage - 1,
						);
						break;
					}

					case "wrap:item:next": {
						state.itemPage = Math.min(
							state.itemPages.length - 1,
							state.itemPage + 1,
						);
						break;
					}

					case "wrap:add-horse": {
						await addSelectedInventory(
							componentInteraction,
							interaction,
							state,
							"horse",
							horses,
						);
						return;
					}

					case "wrap:add-item": {
						await addSelectedInventory(
							componentInteraction,
							interaction,
							state,
							"item",
							basicItems,
						);
						return;
					}

					case "wrap:confirm": {
						collector.stop("wrapped");
						await componentInteraction.deferUpdate();
						try {
							await createGift(
								userId,
								state.horses,
								state.items,
							);
							await interaction.editReply({
								components: [
									statusPanel(
										"Your selected horses and items have been wrapped into a gift!",
									),
								],
							});
						} catch (error: unknown) {
							console.error(
								"Failed to wrap inventory into a gift:",
								error,
							);
							const reason =
								error instanceof Error
									? error.message
									: "An unexpected error occurred.";
							await interaction.editReply({
								components: [
									statusPanel(
										`Could not wrap the gift: ${reason}`,
									),
								],
							});
						}

						return;
					}

					default: {
						break;
					}
				}

				await componentInteraction.update({
					components: [buildPanel(state)],
				});
			})().catch(async (error: unknown) => {
				console.error(
					"Failed to handle gift wrapping control:",
					error,
				);
				await interaction
					.editReply({
						components: [
							statusPanel(
								"Gift wrapping failed. Please try again.",
							),
						],
					})
					.catch((replyError: unknown) => {
						console.error(
							"Failed to report gift wrapping error:",
							replyError,
						);
					});
			});
		});

		collector.on("end", (_, reason) => {
			if (reason === "time") {
				void interaction
					.editReply({
						components: [
							statusPanel("Gift wrapping expired."),
						],
					})
					.catch((error: unknown) => {
						console.error(
							"Failed to expire gift wrapping:",
							error,
						);
					});
			}
		});
	},
};

export default wrapCommand;
