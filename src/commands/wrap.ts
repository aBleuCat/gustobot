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
} from "discord.js";
import {
	decodeTrainedHorseGiftKey,
	encodeTrainedHorseGiftKey,
	getItemEmojiText,
	gift,
	itemName,
	isRegisteredHorseSlug,
} from "../data/items.js";
import {
	nextCustomItemId,
	TrainedHorses,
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
	trainedHorseOptions: WrapOption[];
	horsePages: WrapOption[][];
	itemPages: WrapOption[][];
	trainedHorsePages: WrapOption[][];
	horsePage: number;
	itemPage: number;
	trainedHorsePage: number;
	selectedHorse: string | undefined;
	selectedItem: string | undefined;
	selectedTrainedHorse: string | undefined;
	horses: Map<string, number>;
	items: Map<string, number>;
	trainedHorses: Map<string, number>;
	horseCoins: number;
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
	const trainedHorseLabel = (slug: string) =>
		state.trainedHorseOptions.find(
			(option) => option.slug === slug,
		)?.label ??
		decodeTrainedHorseGiftKey(slug)?.name ??
		"Trained horse";
	const summary = [
		`**Selected horse:** ${state.selectedHorse ? horseName(state.selectedHorse) : "None"}`,
		`**Selected item:** ${state.selectedItem ? itemLabel(state.selectedItem) : "None"}`,
		`**Selected trained horse:** ${state.selectedTrainedHorse ? trainedHorseLabel(state.selectedTrainedHorse) : "None"}`,
		"",
		"## Gift contents",
		"**Horses**",
		...Array.from(
			state.horses,
			([slug, quantity]) => `${quantity} ${horseName(slug)}`,
		),
		...(state.horses.size === 0 ? ["None"] : []),
		"**Trained horses**",
		...Array.from(state.trainedHorses, ([slug]) =>
			trainedHorseLabel(slug),
		),
		...(state.trainedHorses.size === 0 ? ["None"] : []),
		"**Horse coins**",
		state.horseCoins > 0 ? `🪙 ${state.horseCoins}` : "None",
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
	const trainedNavigation =
		new ActionRowBuilder<ButtonBuilder>().addComponents(
			new ButtonBuilder()
				.setCustomId("wrap:trained:previous")
				.setLabel("Trained previous")
				.setStyle(ButtonStyle.Secondary)
				.setDisabled(state.trainedHorsePage === 0),
			new ButtonBuilder()
				.setCustomId("wrap:trained:next")
				.setLabel("Trained next")
				.setStyle(ButtonStyle.Secondary)
				.setDisabled(
					state.trainedHorsePage >=
						state.trainedHorsePages.length - 1,
				),
		);
	const giftActions =
		new ActionRowBuilder<ButtonBuilder>().addComponents(
			new ButtonBuilder()
				.setCustomId("wrap:add-horse")
				.setLabel("Add horse")
				.setStyle(ButtonStyle.Primary)
				.setDisabled(!state.selectedHorse),
			new ButtonBuilder()
				.setCustomId("wrap:add-coins")
				.setLabel("Add horse coins")
				.setStyle(ButtonStyle.Primary),
			new ButtonBuilder()
				.setCustomId("wrap:add-trained")
				.setLabel("Add trained horse")
				.setStyle(ButtonStyle.Primary)
				.setDisabled(!state.selectedTrainedHorse),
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
					state.horses.size +
						state.trainedHorses.size +
						(state.horseCoins > 0 ? 1 : 0) +
						state.items.size ===
						0,
				),
			new ButtonBuilder()
				.setCustomId("wrap:cancel")
				.setLabel("Cancel")
				.setStyle(ButtonStyle.Danger),
		);

	return new ContainerBuilder()
		.addTextDisplayComponents(
			new TextDisplayBuilder().setContent(
				"# Wrap a gift\nChoose a horse, trained horse, or basic item, then press its Add button.",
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
			new TextDisplayBuilder().setContent("## Trained horses"),
		)
		.addActionRowComponents(
			buildSelectRow(
				"wrap:trained",
				"Choose a trained horse",
				state.trainedHorsePages,
				state.trainedHorsePage,
				state.selectedTrainedHorse,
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
		.addActionRowComponents(trainedNavigation)
		.addActionRowComponents(giftActions)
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
	displayName: string,
	remaining: number,
): Promise<ModalSubmitInteraction | undefined> {
	const modalId = `wrap:quantity:${interaction.id}`;
	const quantityInput = new TextInputBuilder()
		.setCustomId("quantity")
		// eslint-disable-next-line @typescript-eslint/no-deprecated
		.setLabel(`Quantity (you have ${remaining})`.slice(0, 45))
		.setStyle(TextInputStyle.Short)
		.setPlaceholder("Enter a whole number")
		.setRequired(true)
		.setMaxLength(16);
	const modal = new ModalBuilder()
		.setCustomId(modalId)
		.setTitle(`Add ${displayName}`.slice(0, 45))
		// eslint-disable-next-line @typescript-eslint/no-deprecated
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
	trainedHorses: Map<string, number>,
	horseCoins: number,
): Promise<void> {
	const itemEmojiPrefixes = new Map(
		await Promise.all(
			items
				.keys()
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
				horses.size > 0 || horseCoins > 0
					? await UserHorses.findOne({ userId }).session(
							session,
						)
					: undefined;
			const itemInventory = await UserItems.findOne({
				userId,
			}).session(session);
			const trainedHorseIds = trainedHorses
				.keys()
				.map((key) => decodeTrainedHorseGiftKey(key)?.id)
				.filter((id): id is string => typeof id === "string")
				.toArray();
			const trainedHorseInventory =
				trainedHorses.size > 0
					? await TrainedHorses.find({
							ownerId: userId,
							_id: { $in: trainedHorseIds },
						}).session(session)
					: [];

			for (const [slug, quantity] of horses) {
				if (
					(horseInventory?.horses.get(slug) ?? 0) < quantity
				) {
					throw new Error(
						`You no longer have ${quantity} ${horseName(slug)}.`,
					);
				}
			}

			if (
				horseCoins > 0 &&
				(horseInventory?.horseCoins ?? 0) < horseCoins
			) {
				throw new Error(
					`You no longer have enough horse coins to add ${horseCoins}.`,
				);
			}

			if (
				trainedHorses.size > 0 &&
				trainedHorseInventory.length !== trainedHorses.size
			) {
				throw new Error(
					"One or more trained horses are no longer available to wrap.",
				);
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

			if (trainedHorseInventory.length > 0) {
				const trainedResult = await TrainedHorses.deleteMany(
					{
						ownerId: userId,
						_id: {
							$in: trainedHorseInventory.map(
								(horse) => horse._id,
							),
						},
					},
					{ session },
				);
				if (
					trainedResult.deletedCount !==
					trainedHorseInventory.length
				) {
					throw new Error(
						"Your trained horse inventory changed before the gift could be wrapped.",
					);
				}
			}

			if (horseCoins > 0) {
				const coinResult = await UserHorses.updateOne(
					{
						userId,
						horseCoins: { $gte: horseCoins },
					},
					{ $inc: { horseCoins: -horseCoins } },
					{ session },
				);
				if (coinResult.matchedCount !== 1) {
					throw new Error(
						"Your horse coin balance changed before the gift could be wrapped.",
					);
				}
			}

			const giftContents: Record<string, number> = {};
			for (const [slug, quantity] of horses) {
				giftContents[`horse_${slug}`] = quantity;
			}

			if (horseCoins > 0) {
				giftContents.horse_coin = horseCoins;
			}

			for (const horse of trainedHorseInventory) {
				giftContents[
					encodeTrainedHorseGiftKey({
						id: horse._id.toString(),
						name: horse.name,
						breed: horse.breed,
						speed: horse.speed,
						speedModifier: horse.speedModifier,
						xp: horse.xp,
					})
				] = 1;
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
			TrainedHorses.find({ ownerId: userId }).lean(),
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
		const [horseInventory, itemInventory, trainedInventory] =
			inventories;

		const horses = new Map(
			[...(horseInventory?.horses ?? [])].filter(
				([slug, count]) =>
					isRegisteredHorseSlug(slug) &&
					Number.isSafeInteger(count) &&
					count > 0,
			),
		);
		const basicItems = new Map(
			[...(itemInventory?.basicItems ?? [])].filter(
				([, count]) =>
					Number.isSafeInteger(count) && count > 0,
			),
		);
		const wrappableTrainedHorses = trainedInventory.filter(
			(horse) =>
				typeof horse.name === "string" &&
				horse.name.trim().length > 0 &&
				horse.name.length <= 100 &&
				typeof horse.breed === "string" &&
				horse.breed.trim().length > 0 &&
				isRegisteredHorseSlug(horse.breed) &&
				typeof horse.speed === "number" &&
				Number.isFinite(horse.speed) &&
				horse.speed >= 0 &&
				typeof horse.speedModifier === "number" &&
				Number.isFinite(horse.speedModifier) &&
				typeof horse.xp === "number" &&
				Number.isSafeInteger(horse.xp) &&
				horse.xp >= 0,
		);
		const trainedHorses = new Map(
			wrappableTrainedHorses.map((horse) => [
				encodeTrainedHorseGiftKey({
					id: horse._id.toString(),
					name: horse.name,
					breed: horse.breed,
					speed: horse.speed,
					speedModifier: horse.speedModifier,
					xp: horse.xp,
				}),
				1,
			]),
		);
		if (
			horses.size === 0 &&
			trainedHorses.size === 0 &&
			basicItems.size === 0 &&
			(horseInventory?.horseCoins ?? 0) < 1
		) {
			await interaction.editReply({
				components: [
					statusPanel(
						"You need at least one horse, trained horse, or basic item to wrap a gift.",
					),
				],
			});
			return;
		}

		const options = await Promise.all([
			makeInventoryOptions(horses, horseName),
			makeInventoryOptions(basicItems, async (slug) =>
				itemName(slug),
			),
			Promise.resolve(
				wrappableTrainedHorses
					.map((horse) => {
						const key = encodeTrainedHorseGiftKey({
							id: horse._id.toString(),
							name: horse.name,
							breed: horse.breed,
							speed: horse.speed,
							speedModifier: horse.speedModifier,
							xp: horse.xp,
						});
						return {
							slug: key,
							label: `${horse.name} (${horseName(horse.breed)})`.slice(
								0,
								100,
							),
							description:
								`Speed ${horse.speed.toFixed(2)}`.slice(
									0,
									100,
								),
						};
					})
					.toSorted((left, right) =>
						left.label.localeCompare(right.label),
					),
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
		const [horseOptions, itemOptions, trainedHorseOptions] =
			options;

		const state: InventorySelection = {
			horseOptions,
			itemOptions,
			trainedHorseOptions,
			horsePages: chunkOptions(horseOptions),
			itemPages: chunkOptions(itemOptions),
			trainedHorsePages: chunkOptions(trainedHorseOptions),
			horsePage: 0,
			itemPage: 0,
			trainedHorsePage: 0,
			selectedHorse: undefined,
			selectedItem: undefined,
			selectedTrainedHorse: undefined,
			horses: new Map(),
			items: new Map(),
			trainedHorses: new Map(),
			horseCoins: 0,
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
					switch (componentInteraction.customId) {
						case "wrap:horses": {
							state.selectedHorse =
								value === undefined
									? undefined
									: state.horsePages[
											state.horsePage
										]?.[Number(value)]?.slug;
							break;
						}

						case "wrap:items": {
							state.selectedItem =
								value === undefined
									? undefined
									: state.itemPages[
											state.itemPage
										]?.[Number(value)]?.slug;
							break;
						}

						case "wrap:trained": {
							state.selectedTrainedHorse =
								value === undefined
									? undefined
									: state.trainedHorsePages[
											state.trainedHorsePage
										]?.[Number(value)]?.slug;
							break;
						}

						default: {
							break;
						}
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

					case "wrap:trained:previous": {
						state.trainedHorsePage = Math.max(
							0,
							state.trainedHorsePage - 1,
						);
						break;
					}

					case "wrap:trained:next": {
						state.trainedHorsePage = Math.min(
							state.trainedHorsePages.length - 1,
							state.trainedHorsePage + 1,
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

					case "wrap:add-coins": {
						const remaining = Math.max(
							0,
							(horseInventory?.horseCoins ?? 0) -
								state.horseCoins,
						);
						if (remaining < 1) {
							await componentInteraction.reply({
								content:
									"You have no more horse coins available to add.",
								flags: [MessageFlags.Ephemeral],
							});
							return;
						}

						const submission = await requestQuantity(
							componentInteraction,
							"horse coins",
							remaining,
						);
						if (!submission) return;
						const quantity = Number(
							submission.fields
								.getTextInputValue("quantity")
								.trim(),
						);
						if (
							!Number.isSafeInteger(quantity) ||
							quantity < 1
						) {
							await submission.reply({
								content:
									"Enter a positive whole number.",
								flags: [MessageFlags.Ephemeral],
							});
							return;
						}

						if (quantity > remaining) {
							await submission.reply({
								content: `You only have ${remaining} horse coins available to add.`,
								flags: [MessageFlags.Ephemeral],
							});
							return;
						}

						state.horseCoins += quantity;
						await submission.deferUpdate();
						await interaction.editReply({
							components: [buildPanel(state)],
						});
						return;
					}

					case "wrap:add-trained": {
						if (!state.selectedTrainedHorse) {
							await componentInteraction.reply({
								content:
									"Select a trained horse first.",
								flags: [MessageFlags.Ephemeral],
							});
							return;
						}

						if (
							state.trainedHorses.has(
								state.selectedTrainedHorse,
							)
						) {
							await componentInteraction.reply({
								content:
									"That trained horse is already in the gift.",
								flags: [MessageFlags.Ephemeral],
							});
							return;
						}

						state.trainedHorses.set(
							state.selectedTrainedHorse,
							1,
						);
						await componentInteraction.update({
							components: [buildPanel(state)],
						});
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
								state.trainedHorses,
								state.horseCoins,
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
