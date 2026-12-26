import type {
	ApplicationEmoji,
	Client,
	Collection,
	Snowflake,
} from "discord.js";

let client: Client | undefined;
let emojis: Collection<Snowflake, ApplicationEmoji> | undefined;

export async function registerEmojiHelper(
	cli: Client,
): Promise<void> {
	client = cli;
	const { application: app } = client;
	if (!app) {
		throw new Error(
			"Cannot cache application emojis before the client is ready.",
		);
	}

	emojis = await app.emojis.fetch();
	console.log(`Cached ${emojis.size} emojis`);
}

export async function getEmoji(
	name: string,
): Promise<ApplicationEmoji | undefined> {
	if (!client) {
		throw new Error(
			"Emoji helper has not been registered with a Discord client.",
		);
	}

	if (!emojis) {
		const { application: app } = client;
		if (!app) {
			throw new Error(
				"Cannot fetch application emojis before the client is ready.",
			);
		}

		emojis = await app.emojis.fetch();
	}

	return emojis?.find((emoji) => emoji.name === name);
}
