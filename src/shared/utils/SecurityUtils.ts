class SecurityUtils {
  static PASSWORD_REQUIREMENTS = {
    minLength: parseInt(process.env.PASSWORD_MIN_LENGTH || "8"),
    requireUppercase:
      (process.env.PASSWORD_REQUIRE_UPPERCASE || "true") === "true",
    requireLowercase:
      (process.env.PASSWORD_REQUIRE_LOWERCASE || "true") === "true",
    requireNumbers: (process.env.PASSWORD_REQUIRE_NUMBERS || "true") === "true",
    requireSymbols: (process.env.PASSWORD_REQUIRE_SYMBOLS || "true") === "true",
  };

  /**
   *
   * @param {string} password
   * @returns {Object} Validation res. with success flag and errors
   */
  static validatePassword(password: unknown) {
    const errors = [];
    const requirements = this.PASSWORD_REQUIREMENTS;

    if (typeof password !== "string" || !password) {
      return {
        success: false,
        errors: ["Password is required"],
      };
    }

    if (Buffer.byteLength(password, "utf8") > 72) {
      errors.push("Password must be at most 72 UTF-8 bytes");
    }

    if (password.length < requirements.minLength) {
      errors.push(
        `Password must be at least ${requirements.minLength} chars long!`,
      );
    }

    if (requirements.requireUppercase && !/[A-Z]/.test(password)) {
      errors.push("Password must contain at least one uppercase letter");
    }

    if (requirements.requireLowercase && !/[a-z]/.test(password)) {
      errors.push("Password must contain at least one lowercase letter");
    }

    if (requirements.requireNumbers && !/[0-9]/.test(password)) {
      errors.push("Password must contain at least one number");
    }

    if (requirements.requireSymbols && !/[^A-Za-z0-9]/.test(password)) {
      errors.push("Password must contain at least one special character");
    }

    // Check for common weak passwords
    const weakPassword = [
      "password",
      "123456",
      "qwerty",
      "admin",
      "letmein",
      "password123",
      "admin123",
      "12345678",
      "welcome",
    ];

    if (weakPassword.includes(password.toLowerCase())) {
      errors.push("Password is too common and easily guessable");
    }

    return {
      success: errors.length === 0,
      errors,
    };
  }
}

export default SecurityUtils;
