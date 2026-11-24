import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	type ChatInputCommandInteraction,
	MessageFlags,
	SlashCommandSubcommandBuilder,
} from "discord.js";
import mongoose from "mongoose";
import { config } from "../../lib/config.js";
import { UserHorses } from "../../lib/models.js";

const DUNG_BEETLES_REQUIRED = 10;
const RITUAL_TIMEOUT_MS = 60_000;

export const data = new SlashCommandSubcommandBuilder()
	.setName("ritual")
	.setDescription("Participate in the great ritual of john kim");

export async function execute(
	interaction: ChatInputCommandInteraction,
) {
	const userId = interaction.user.id;
	const inventory = await UserHorses.findOne({ userId });
	const dungBeetleCount = inventory?.horses.get("dung_beetle") ?? 0;
	if (dungBeetleCount < DUNG_BEETLES_REQUIRED) {
		return interaction.reply({
			content: `You don't have enough dung beetles to take part of this ritual. You need to offer 10 dung beetles, but you currently have ${dungBeetleCount}.`,
			flags: [MessageFlags.Ephemeral],
		});
	}

	const actionRow =
		new ActionRowBuilder<ButtonBuilder>().addComponents(
			new ButtonBuilder()
				.setCustomId("john_kim_ritual")
				.setLabel("Confirm")
				.setStyle(ButtonStyle.Success),
		);

	const response = await interaction.reply({
		content: `You can offer 10 dung beetles to the Gustovian gods to obtain one John Kim in this ritual. You have a 1 in 3 chance to obtain a John Kim through this ritual.\nPress confirm to offer your dung beetles. You currently have ${dungBeetleCount} dung beetles.`,
		components: [actionRow],
	});

	const message = await response.fetch();
	const collector = message.createMessageComponentCollector({
		filter: (buttonInteraction) =>
			buttonInteraction.customId === "john_kim_ritual",
		time: RITUAL_TIMEOUT_MS,
	});

	collector.on("collect", (buttonInteraction) => {
		void (async () => {
			if (buttonInteraction.user.id !== userId) {
				await buttonInteraction.reply({
					content: `Only <@${userId}> can perform this ritual.`,
					flags: [MessageFlags.Ephemeral],
				});
				return;
			}

			collector.stop("accepted");
			const isWon =
				Math.random() < config.RITUAL_SUCCESS_PROBABILITY;

			try {
				await buttonInteraction.deferUpdate();
				const session = await mongoose.startSession();
				let isExchanged = false;
				try {
					await session.withTransaction(async () => {
						isExchanged = false;
						const result = await UserHorses.updateOne(
							{
								userId,
								"horses.dung_beetle": {
									$gte: DUNG_BEETLES_REQUIRED,
								},
							},
							{
								$inc: {
									"horses.dung_beetle":
										-DUNG_BEETLES_REQUIRED,
									"horses.john_kim": isWon ? 1 : 0,
								},
							},
							{ session },
						);
						isExchanged = result.modifiedCount === 1;
					});
				} finally {
					await session.endSession();
				}

				await buttonInteraction.editReply({
					content: isExchanged
						? isWon
							? "The ritual succeeds! You offered 10 dung beetles and received a John Kim."
							: "The ritual fails. The gods consume your 10 dung beetles, but grant you no John Kim."
						: "The ritual could not proceed because you no longer have 10 dung beetles.",
					components: [],
				});
			} catch (error: unknown) {
				console.error(
					"John Kim ritual transaction failed:",
					error,
				);
				await buttonInteraction.editReply({
					content:
						"The ritual could not be completed due to a transaction error. Please run it again.",
					components: [],
				});
			}
		})().catch((error: unknown) => {
			console.error(
				"John Kim ritual confirmation failed:",
				error,
			);
		});
	});

	collector.on("end", (_, reason) => {
		if (reason === "time") {
			void response
				.edit({
					content: "The ritual offer has expired.",
					components: [],
				})
				.catch((error: unknown) => {
					console.error(
						"Failed to expire John Kim ritual offer:",
						error,
					);
				});
		}
	});
}
