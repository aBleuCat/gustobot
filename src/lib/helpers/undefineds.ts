export function notUndefined<T>(value: T | undefined): T {
	return value ?? thrw("undefined")
}

function thrw(str: string): never {
	throw new Error(`Value cannot be ${str}!`)
}

export function notNullOrUndefined<T>(value: T | undefined | null): T {
	return value ?? thrw("null or undefined")
}

export function isNullOrUndefined<T>(value: T | undefined | null): value is undefined | null {
	return value == null
}