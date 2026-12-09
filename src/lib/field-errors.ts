export type FieldErrors = Record<string, string>;

export class FieldError extends Error {
    constructor(public readonly field: string, message: string) { super(message); }
}

export function collectFieldErrors(issues: readonly {path: readonly PropertyKey[]; message:string}[]): FieldErrors {
    const errors: FieldErrors = Object.create(null);
    for (const issue of issues) {
        const field = issue.path.every(part => typeof part !== 'symbol') ? issue.path.join('.') : '';
        if (field && !Object.hasOwn(errors, field)) errors[field] = issue.message;
    }
    return {...errors};
}
