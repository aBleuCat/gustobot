export function notUndefined<T>(value: T | undefined): T {
	return value ?? thrw()
}

function thrw(): never {
	throw new Error("Value cannot be undefined!")
}