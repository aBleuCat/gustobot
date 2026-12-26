import {
	GlobalEffects,
	ServerEffects,
	UserEffects,
} from "../models.js";
import { immutConfig } from "../config.js";

let isCleanupInProgress = false;

export async function clearExpiredEffects(): Promise<void> {
	if (isCleanupInProgress) return;
	isCleanupInProgress = true;

	try {
		const now = new Date();

		const [globalResult, userResult, serverResult] =
			await Promise.all([
				GlobalEffects.deleteMany({ endTime: { $lte: now } }),
				UserEffects.updateMany(
					{},
					{
						$pull: {
							effects: { endTime: { $lte: now } },
						},
					},
				),
				ServerEffects.updateMany(
					{},
					{
						$pull: {
							effects: { endTime: { $lte: now } },
						},
					},
				),
			]);

		const clearedCount =
			globalResult.deletedCount +
			userResult.modifiedCount +
			serverResult.modifiedCount;
		if (clearedCount > 0) {
			console.log(
				`[EffectCleanup] Cleared expired effects; removed ${globalResult.deletedCount} global documents and updated ${userResult.modifiedCount} user documents and ${serverResult.modifiedCount} server documents.`,
			);
		}
	} catch (error: unknown) {
		console.error(
			"[EffectCleanup] Failed to clear expired effects:",
			error,
		);
	} finally {
		isCleanupInProgress = false;
	}
}

export function startEffectCleanupTask(): void {
	console.log("[EffectCleanup] Task initialized.");
	void clearExpiredEffects();
	setInterval(() => {
		void clearExpiredEffects();
	}, immutConfig.MINUTE_MS);
}
