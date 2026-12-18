/*
* AppError - Custom error class for handling application-specific errors with additional context.
* This class can be extended in the future to include additional properties or methods as needed.
*/

class AppError extends Error {
    statusCode: number;
    errors: unknown;
    isOperational: boolean;
    retryAfter?: number;
    constructor(message: string, statusCode = 500, errors: unknown = null){
        super(message);
        this.statusCode = statusCode;
        this.errors = errors;
        this.isOperational = true; // To differentiate between operational errors and programming errors
        Error.captureStackTrace(this, this.constructor);
    }
}

export default AppError;