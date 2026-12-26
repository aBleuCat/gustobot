import type mongoose from "mongoose";
import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	ComponentType,
	ContainerBuilder,
	MessageFlags,
	SectionBuilder,
	SeparatorBuilder,
	SlashCommandSubcommandBuilder,
	TextDisplayBuilder,
	type ButtonInteraction,
	type ChatInputCommandInteraction,
	type User,
} from "discord.js";
import {
	allItems,
	getItemEmojiText,
	itemName,
} from "../../data/items.js";
import { immutConfig } from "../../lib/config.js";
import { UserItems, type IUserItems } from "../../lib/models.js";
import { confirmAndUseItem } from "../lib/item-use-helper.js";

type RegisteredItem = (typeof allItems)[keyof typeof allItems];
type InventoryEntry =
	| {
			type: "basic";
			slug: string;
			name: string;
			emoji: string;
			description: string;
			count: number;
	  }
	| {
			type: "custom";
			name: string;
			emoji: string;
			mongoId: mongoose.Types.ObjectId;
			customId: number;
			data: Map<string, number>;
			origin?: string;
			originTime: Date;
			item: RegisteredItem | undefined;
	  };

const INVENTORY_PAGE_SIZE = 4;
const INVENTORY_TIMEOUT_MS = 10 * immutConfig.MINUTE_MS;
const USE_BUTTON_PREFIX = "items:inventory:use:";

export const data = new SlashCommandSubcommandBuilder()
	.setName("inventory")
	.setDescription("View and use items in your inventory")
	.addUserOption((option) =>
		option
			.setName("user")
			.setDescription("Whose inventory to view")
			.setRequired(false),
	)
	.addBooleanOption((option) =>
		option
			.setName("ephemeral")
			.setDescription("Only show this inventory to you")
			.setRequired(false),
	);

async function createInventoryEntries(
	inventory: IUserItems | undefined,
): Promise<InventoryEntry[]> {
	const basicEntries = await Promise.all(
		[...(inventory?.basicItems ?? [])]
			.filter(
				([, count]) =>
					Number.isSafeInteger(count) && count > 0,
			)
			.map(async ([slug, count]) => {
				const item = Object.values(allItems).find(
					(candidate) => candidate.config.slug === slug,
				);
				return {
					type: "basic" as const,
					slug,
					name: item?.config.name ?? itemName(slug),
					emoji: await getItemEmojiText(slug),
					description:
						item?.config.description ??
						"Description unavailable.",
					count,
				};
			}),
	);
	const customEntries = await Promise.all(
		(inventory?.customizableItems ?? []).map(
			async (customItem) => {
				const item = Object.values(allItems).find(
					(candidate) =>
						candidate.config.customizable &&
						[
							candidate.config.name,
							candidate.config.slug,
						].includes(customItem.name),
				);
				return {
					type: "custom" as const,
					name: item?.config.name ?? customItem.name,
					emoji: await getItemEmojiText(
						item?.config.slug ?? customItem.name,
					),
					mongoId: customItem._id,
					customId: customItem.customId,
					data: customItem.data,
					...(customItem.origin && {
						origin: customItem.origin,
					}),
					originTime: customItem.originTime,
					item,
				};
			},
		),
	);
	const entries: InventoryEntry[] = [
		...basicEntries,
		...customEntries,
	];

	return entries.toSorted((left, right) =>
		left.name.localeCompare(right.name),
	);
}

function customItemDescription(
	entry: Extract<InventoryEntry, { type: "custom" }>,
): string {
	const itemConfig = entry.item?.config;
	const fields = itemConfig
		? itemConfig
				.visibleProps(entry.data)
				.map(
					(prop) =>
						`${itemConfig.customDataKeyName?.(prop) ?? prop}: ${entry.data.get(prop) ?? "—"}`,
				)
		: [...entry.data].map(([key, value]) => `${key}: ${value}`);
	const origin = entry.origin
		? `Given by <@${entry.origin}> on <t:${Math.floor(entry.originTime.getTime() / 1000)}:F>`
		: `Created <t:${Math.floor(entry.originTime.getTime() / 1000)}:F>`;

	return [
		`### ${entry.emoji}${entry.name}`,
		itemConfig?.description ?? "Description unavailable.",
		...fields,
		`Origin: ${origin}`,
		`-# ID: #${entry.customId.toString(16)}`,
	].join("\n");
}

function buildItemSection(
	entry: InventoryEntry,
	entryIndex: number,
	canUse: boolean,
): SectionBuilder {
	const text =
		entry.type === "basic"
			? `### ${entry.emoji}${entry.name} (${entry.count}x)\n${entry.description}`
			: customItemDescription(entry);
	const useButton = new ButtonBuilder()
		.setCustomId(`${USE_BUTTON_PREFIX}${entryIndex}`)
		.setLabel("Use")
		.setStyle(ButtonStyle.Primary)
		.setDisabled(
			!canUse || (entry.type === "custom" && !entry.item),
		);

	return new SectionBuilder()
		.addTextDisplayComponents(
			new TextDisplayBuilder().setContent(text),
		)
		.setButtonAccessory(useButton);
}

function buildInventoryComponents(
	displayName: string,
	entries: InventoryEntry[],
	page: number,
	canUse: boolean,
): Array<ContainerBuilder | ActionRowBuilder<ButtonBuilder>> {
	const totalCount = entries.reduce(
		(total, entry) =>
			total + (entry.type === "basic" ? entry.count : 1),
		0,
	);
	const pageCount = Math.max(
		1,
		Math.ceil(entries.length / INVENTORY_PAGE_SIZE),
	);
	const currentPage = Math.min(Math.max(page, 0), pageCount - 1);
	const startIndex = currentPage * INVENTORY_PAGE_SIZE;
	const pageEntries = entries.slice(
		startIndex,
		startIndex + INVENTORY_PAGE_SIZE,
	);
	const summary = new ContainerBuilder()
		.addTextDisplayComponents(
			new TextDisplayBuilder().setContent(
				`# ${displayName}'s items\n${canUse ? "You have" : `${displayName} has`} ${totalCount} item${totalCount === 1 ? "" : "s"}.\nPage ${currentPage + 1} of ${pageCount}`,
			),
		)
		.setAccentColor(0xcb_a6_f7);
	const items = new ContainerBuilder().setAccentColor(0xcb_a6_f7);

	if (pageEntries.length === 0) {
		items.addTextDisplayComponents(
			new TextDisplayBuilder().setContent(
				canUse
					? "You do not have any items yet."
					: `${displayName} does not have any items yet.`,
			),
		);
	} else {
		for (const [offset, entry] of pageEntries.entries()) {
			if (offset > 0) {
				items.addSeparatorComponents(
					new SeparatorBuilder().setDivider(true),
				);
			}

			items.addSectionComponents(
				buildItemSection(entry, startIndex + offset, canUse),
			);
		}
	}

	const pagination =
		new ActionRowBuilder<ButtonBuilder>().addComponents(
			new ButtonBuilder()
				.setCustomId("items:inventory:previous")
				.setLabel("⬅️")
				.setStyle(ButtonStyle.Secondary)
				.setDisabled(currentPage === 0),
			new ButtonBuilder()
				.setCustomId("items:inventory:next")
				.setLabel("➡️")
				.setStyle(ButtonStyle.Secondary)
				.setDisabled(currentPage >= pageCount - 1),
		);

	return [summary, items, pagination];
}

async function renderInventory(
	interaction: ChatInputCommandInteraction,
	targetUser: User,
	isEphemeral: boolean,
	requestedPage: number,
): Promise<void> {
	const inventory = await UserItems.findOne({
		userId: targetUser.id,
	});
	const entries = await createInventoryEntries(
		inventory ?? undefined,
	);
	const displayName = interaction.inGuild()
		? (interaction.guild?.members.cache.get(targetUser.id)
				?.displayName ?? targetUser.displayName)
		: targetUser.displayName;
	const components = buildInventoryComponents(
		displayName,
		entries,
		requestedPage,
		targetUser.id === interaction.user.id,
	);
	const messageOptions = {
		components,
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

	const message = await interaction.fetchReply();
	const collector = message.createMessageComponentCollector({
		componentType: ComponentType.Button,
		time: INVENTORY_TIMEOUT_MS,
	});
	const pageCount = Math.max(
		1,
		Math.ceil(entries.length / INVENTORY_PAGE_SIZE),
	);
	const currentPage = Math.min(
		Math.max(requestedPage, 0),
		pageCount - 1,
	);

	collector.on(
		"collect",
		(buttonInteraction: ButtonInteraction) => {
			void (async () => {
				if (
					buttonInteraction.user.id !== interaction.user.id
				) {
					await buttonInteraction.reply({
						content:
							"Only the person who opened this inventory can use these controls.",
						flags: [MessageFlags.Ephemeral],
					});
					return;
				}

				if (
					buttonInteraction.customId ===
					"items:inventory:previous"
				) {
					collector.stop("page");
					await buttonInteraction.deferUpdate();
					await renderInventory(
						interaction,
						targetUser,
						isEphemeral,
						currentPage - 1,
					);
					return;
				}

				if (
					buttonInteraction.customId ===
					"items:inventory:next"
				) {
					collector.stop("page");
					await buttonInteraction.deferUpdate();
					await renderInventory(
						interaction,
						targetUser,
						isEphemeral,
						currentPage + 1,
					);
					return;
				}

				if (targetUser.id !== interaction.user.id) {
					await buttonInteraction.reply({
						content:
							"You can only use items from your own inventory.",
						flags: [MessageFlags.Ephemeral],
					});
					return;
				}

				if (
					!buttonInteraction.customId.startsWith(
						USE_BUTTON_PREFIX,
					)
				) {
					await buttonInteraction.deferUpdate();
					return;
				}

				const entryIndex = Number(
					buttonInteraction.customId.slice(
						USE_BUTTON_PREFIX.length,
					),
				);
				const entry = entries[entryIndex];
				if (!entry || !Number.isSafeInteger(entryIndex)) {
					await buttonInteraction.reply({
						content: "That item selection is invalid.",
						flags: [MessageFlags.Ephemeral],
					});
					return;
				}

				collector.stop("use");
				await buttonInteraction.deferUpdate();
				await confirmAndUseItem(
					interaction,
					entry.type === "custom"
						? entry.mongoId
						: entry.slug,
					async () =>
						renderInventory(
							interaction,
							targetUser,
							isEphemeral,
							currentPage,
						),
					{
						isComponentsV2: true,
						isEphemeral,
					},
				);
			})().catch((error: unknown) => {
				console.error(
					"Failed to handle item inventory interaction:",
					error,
				);
				void interaction
					.editReply({
						components: [
							new ContainerBuilder()
								.addTextDisplayComponents(
									new TextDisplayBuilder().setContent(
										"The inventory action could not be completed. Please run `/items inventory` again.",
									),
								)
								.setAccentColor(0xf3_8b_a8),
						],
						allowedMentions: { parse: [] },
					})
					.catch((replyError: unknown) => {
						console.error(
							"Failed to report the inventory interaction error:",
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
					components: [
						new ContainerBuilder()
							.addTextDisplayComponents(
								new TextDisplayBuilder().setContent(
									"This inventory view expired. Run `/items inventory` to open it again.",
								),
							)
							.setAccentColor(0xf3_8b_a8),
					],
					allowedMentions: { parse: [] },
				})
				.catch((error: unknown) => {
					console.error(
						"Failed to expire item inventory view:",
						error,
					);
				});
		}
	});
}

export async function execute(
	interaction: ChatInputCommandInteraction,
): Promise<void> {
	const targetUser =
		interaction.options.getUser("user") ?? interaction.user;
	const isEphemeral =
		interaction.options.getBoolean("ephemeral") ?? true;
	await interaction.reply({
		components: [
			new ContainerBuilder()
				.addTextDisplayComponents(
					new TextDisplayBuilder().setContent(
						"Loading inventory…",
					),
				)
				.setAccentColor(0xcb_a6_f7),
		],
		flags: isEphemeral
			? [MessageFlags.Ephemeral, MessageFlags.IsComponentsV2]
			: [MessageFlags.IsComponentsV2],
		allowedMentions: { parse: [] },
	});
	try {
		await renderInventory(
			interaction,
			targetUser,
			isEphemeral,
			0,
		);
	} catch (error: unknown) {
		console.error("Failed to render item inventory:", error);
		await interaction.editReply({
			components: [
				new ContainerBuilder()
					.addTextDisplayComponents(
						new TextDisplayBuilder().setContent(
							"The inventory could not be loaded. Please try again.",
						),
					)
					.setAccentColor(0xf3_8b_a8),
			],
			allowedMentions: { parse: [] },
		});
	}
}
