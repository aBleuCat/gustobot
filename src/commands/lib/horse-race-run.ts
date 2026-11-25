import { setTimeout as sleep } from "node:timers/promises";
import { EmbedBuilder, type Message } from "discord.js";
import { config } from "../../lib/config.js";
import type { ITrainedHorsesProps } from "../../lib/models.js";
import { randItem } from "../../lib/helpers/random-helpers.js";
import { recordUserStatsAndNotify } from "../../lib/helpers/user-stats.js";
import type { ReadyRaceChallenge } from "./horse-race-challenge.js";

const RACE_TRACK_VISUAL_LENGTH = 10;
type RaceSettings = Pick<
	typeof config,
	| "RACE_RANDOM_JITTER"
	| "RACE_TRACK_LENGTH"
	| "MAX_RACE_DURATION"
	| "RACE_MORALE_FACTOR"
>;

type RacingHorse = {
	position: number;
	userId: string;
	horse: ITrainedHorsesProps;
};

const specialHorseIcons: Record<string, string> = {
	unicorn: "🦄",
	dung_beetle: "🪲",
};

function createTrackDisplay(
	users: RacingHorse[],
	commentary: string,
	trackLength: number,
): EmbedBuilder {
	const tracks = Array.from({ length: users.length }, () => [
		"🚦",
		...Array.from(
			{ length: RACE_TRACK_VISUAL_LENGTH },
			() => "◻️",
		),
		"🏁",
	]);
	for (const [index, user] of users.entries()) {
		const position =
			user.position >= trackLength
				? RACE_TRACK_VISUAL_LENGTH
				: Math.floor(
						user.position /
							(trackLength / RACE_TRACK_VISUAL_LENGTH),
					);
		if (!tracks[index]) {
			continue;
		}

		tracks[index][position + 1] =
			specialHorseIcons[user.horse.breed] ?? "🏇";
	}

	return new EmbedBuilder()
		.setTitle("Horse Race")
		.setDescription(commentary)
		.addFields(
			Array.from({ length: users.length }, (_, i) => ({
				name: users[i]?.horse.name ?? "Horse",
				value:
					tracks[i]?.join("") ??
					[
						"🚦",
						...Array.from(
							{
								length: RACE_TRACK_VISUAL_LENGTH,
							},
							() => "◻️",
						),
						"🏁",
					].join(""),
			})),
		);
}

const commentaryStrings = {
	lead: [
		"$horse is in the lead!",
		"$horse is first, but it's fine, first is the worst anyway",
		"$horse has the high ground!",
		"$horse came, $horse saw, $horse conquered",
		"$horse seizes the vanguard!",
		"The crown sits heavy, but $horse wears it like a king!",
		"$horse is the throne",
		"$horse finds a way, or they make one!",
	],
	significantLead: [
		"$horse is leaving everyone else in the dust!",
		"$horse is humbling the competition!",
		"Why are we just letting $horse win?",
		"$horse is mogging their competitors",
		"$horse's enemies are many, their equals are none",
		"$horse is running like he runs from the cops!",
		"Everyone fights for second place while $horse takes the crown",
		"Long story short, it's over. $horse is too far ahead.",
		"Kings have divine right to rule, and $horse has divine right to win",
		"History will be kind to $horse, for they intend to write it",
		"$horse has crossed the Rubicon while everyone is still tying their shoes!",
		"$horse is a punishment from God Himself",
	],
	overtake: [
		"$horse overtakes $horse2 and takes first!",
		"$horse gallops ahead of $horse2 and takes the lead!",
		"It's like taking candy from a baby - $horse, to $horse2",
		"$horse2 has lost the Mandate of Heaven. $horse takes the crown!",
		"$horse does unto $horse2 as Brutus did unto Caesar",
	],
};

function getCommentary(raceTimeline: RacingHorse[][]) {
	const commentaryArray: string[] = [];
	for (const [i, tick] of raceTimeline.entries()) {
		if (i === 0) {
			commentaryArray.push("Go!");
			continue;
		}

		const currentPositions = tick.toSorted(
			(a, b) => b.position - a.position,
		);
		const previousPositions = raceTimeline[i - 1]?.toSorted(
			(a, b) => b.position - a.position,
		);
		const firstPlace = currentPositions[0];
		const secondPlace = currentPositions[1];
		const previousFirstPlace = previousPositions?.[0];
		if (!firstPlace || !secondPlace) {
			continue;
		}

		if (firstPlace.position - secondPlace.position > 300) {
			commentaryArray.push(
				randItem(
					commentaryStrings.significantLead,
				)?.replaceAll("$horse", firstPlace.horse.name) ??
					"woah",
			);
		} else if (
			previousFirstPlace &&
			previousFirstPlace.horse !== firstPlace.horse
		) {
			commentaryArray.push(
				randItem(commentaryStrings.overtake)
					?.replaceAll(
						"$horse2",
						previousFirstPlace.horse.name,
					)
					.replaceAll("$horse", firstPlace.horse.name) ??
					"woah",
			);
		} else {
			commentaryArray.push(
				randItem(commentaryStrings.lead)?.replaceAll(
					"$horse",
					firstPlace.horse.name,
				) ?? "woah",
			);
		}
	}

	return commentaryArray;
}

function computeRace(
	horses: ReadyRaceChallenge,
	settings: RaceSettings,
): RacingHorse[][] {
	let isExistsWinner = false;
	const computedRace: RacingHorse[][] = [
		horses.participants.map(({ id, horse }): RacingHorse => ({
			position: 0,
			userId: id,
			horse,
		})),
	];
	const morale = Object.fromEntries(
		horses.participants.map((p) => [
			p.id,
			Math.ceil(Math.random() * settings.RACE_MORALE_FACTOR),
		]),
	);
	while (
		!isExistsWinner &&
		computedRace.length <= settings.MAX_RACE_DURATION
	) {
		const lastTick = computedRace.at(-1);
		if (!lastTick) {
			continue;
		}

		const newTick: RacingHorse[] = [];
		for (const { position, userId, horse } of lastTick) {
			const positionDelta =
				horse.speed +
				Math.round(
					(Math.random() - 0.5) *
						2 *
						settings.RACE_RANDOM_JITTER,
				) +
				(morale[userId] ?? 0);
			const newPosition =
				positionDelta <= 0
					? position
					: position + positionDelta;
			newTick.push({
				position: newPosition,
				userId,
				horse,
			});
		}

		computedRace.push(newTick);
		if (
			newTick.some(
				(horse) =>
					horse.position >= settings.RACE_TRACK_LENGTH,
			)
		) {
			isExistsWinner = true;
		}
	}

	return computedRace;
}

/**
 Calculate the amount of XP each horse deserves. Do not use this version.
 @param finalTick The final tick. Should be sorted from first place to last place.
 @param ticksElapsed Self-explanatory
 */
function calculateXp(finalTick: RacingHorse[], ticksElapsed: number) {
	const xpResults: Array<RacingHorse & { xp: number }> = [];
	const raceResults = finalTick.map((racer) => ({
		...racer,
		avgSpeed:
			ticksElapsed > 0 ? racer.position / ticksElapsed : 0,
	}));
	for (const [i, racer] of raceResults.entries()) {
		const { horse, avgSpeed } = racer;
		let xpSum = 0;
		if (avgSpeed > horse.speed + 10) {
			xpSum += avgSpeed - horse.speed - 10;
		}

		const beatenRacers = raceResults.slice(i + 1);
		for (const beatenRacer of beatenRacers) {
			if (beatenRacer.horse.speed <= horse.speed - 15) continue;
			xpSum += (beatenRacer.horse.speed - horse.speed + 15) * 2;
		}

		for (const competitor of raceResults) {
			if (
				competitor === racer ||
				competitor.horse.speed <= horse.speed - 15
			) {
				continue;
			}

			xpSum += competitor.horse.speed - horse.speed + 15;
		}

		if (
			raceResults.every(
				(user) => !(user.position > racer.position),
			)
		) {
			xpSum *= 1.2;
		}

		xpResults.push({ ...racer, xp: xpSum });
	}

	return xpResults;
}

export async function executeRace(
	horses: ReadyRaceChallenge,
	message: Message,
) {
	const settings: RaceSettings = {
		RACE_RANDOM_JITTER: config.RACE_RANDOM_JITTER,
		RACE_TRACK_LENGTH: config.RACE_TRACK_LENGTH,
		MAX_RACE_DURATION: config.MAX_RACE_DURATION,
		RACE_MORALE_FACTOR: config.RACE_MORALE_FACTOR,
	};
	const race = computeRace(horses, settings);
	const commentary = getCommentary(race);
	const final = race
		.at(-1)
		?.toSorted((a, b) => b.position - a.position);
	const winner = final?.[0];
	for (const [i, tick] of race.entries()) {
		/* eslint-disable no-await-in-loop -- You need await in loop because these updates shouldn't happen at once */
		await message.edit({
			embeds: [
				createTrackDisplay(
					tick,
					commentary[i] ?? "exciting race, innit?",
					settings.RACE_TRACK_LENGTH,
				),
			],
		});
		await sleep(1000);
		/* eslint-enable no-await-in-loop */
	}

	const hasRaceCompleted = Boolean(
		final?.some(
			(horse) => horse.position >= settings.RACE_TRACK_LENGTH,
		),
	);
	if (final) {
		await Promise.all(
			final.map(async (horse) =>
				recordUserStatsAndNotify(
					horse.userId,
					{
						increments: { "races.racesParticipated": 1 },
					},
					(payload) => message.reply(payload),
				),
			),
		);
	}

	if (final && hasRaceCompleted) {
		const winnerId = final.find(
			(horse) => horse.position >= settings.RACE_TRACK_LENGTH,
		)?.userId;
		if (!winnerId) {
			throw new Error(
				"Completed race has no horse at the finish line.",
			);
		}

		await Promise.all(
			final.map(async (horse) =>
				recordUserStatsAndNotify(
					horse.userId,
					{
						increments: {
							...(horse.userId === winnerId
								? { "races.racesWon": 1 }
								: { "races.racesLost": 1 }),
						},
					},
					(payload) => message.reply(payload),
				),
			),
		);
	}

	const resultsEmbed = new EmbedBuilder()
		.setTitle("Results")
		.setDescription(
			`The winner is...\n**${winner?.horse.name ?? "no one?"}**`,
		);
	const statsEmbed = new EmbedBuilder().setTitle("Speed Stats");
	if (final) {
		const players = final.map((player) => player.horse.name);
		const finalPositions = final.map((player) =>
			Math.round(player.position),
		);
		resultsEmbed.addFields(
			{
				name: "Players",
				value: players.join("\n"),
				inline: true,
			},
			{
				name: "Final Position",
				value: finalPositions.join("\n"),
				inline: true,
			},
		);

		const ticksElapsed = race.length - 1;
		const nominalSpeeds = final.map((player) =>
			player.horse.speed.toFixed(2),
		);
		const averageSpeeds = final.map((player) =>
			ticksElapsed > 0
				? (player.position / ticksElapsed).toFixed(2)
				: "0.00",
		);
		statsEmbed.addFields(
			{
				name: "Players",
				value: players.join("\n"),
				inline: true,
			},
			{
				name: "Nominal Speed",
				value: nominalSpeeds.join("\n"),
				inline: true,
			},
			{
				name: "Average Speed",
				value: averageSpeeds.join("\n"),
				inline: true,
			},
		);
	}

	await message.edit({
		content: hasRaceCompleted
			? "The race has ended."
			: "This race was taking too long, so it ended.",
		embeds: [resultsEmbed, statsEmbed],
	});
}
