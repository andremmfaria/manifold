export interface PasswordPolicy {
  min_length: number;
  require_uppercase: boolean;
  require_number: boolean;
  require_symbol: boolean;
}

export function validatePassword(password: string, policy: PasswordPolicy): string[] {
  const errors: string[] = [];
  if (password.length < policy.min_length) {
    errors.push(`Password must be at least ${policy.min_length} characters.`);
  }
  if (policy.require_uppercase && !/[A-Z]/.test(password)) {
    errors.push("Password must contain an uppercase letter.");
  }
  if (policy.require_number && !/[0-9]/.test(password)) {
    errors.push("Password must contain a number.");
  }
  if (policy.require_symbol && !/[^A-Za-z0-9]/.test(password)) {
    errors.push("Password must contain a symbol.");
  }
  return errors;
}
