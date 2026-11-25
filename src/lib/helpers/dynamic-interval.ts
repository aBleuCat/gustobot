export type DynamicInterval = {
	stop: () => void;
};

export function setDynamicInterval(
	callback: () => void,
	getDelay: () => number,
): DynamicInterval {
	let isStopped = false;
	let timer: NodeJS.Timeout;

	const schedule = () => {
		if (isStopped) return;
		timer = setTimeout(() => {
			if (isStopped) return;
			try {
				callback();
			} finally {
				schedule();
			}
		}, getDelay());
	};

	schedule();

	return {
		stop() {
			isStopped = true;
			clearTimeout(timer);
		},
	};
}
