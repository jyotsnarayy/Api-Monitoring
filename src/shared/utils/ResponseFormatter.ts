class ResponseFormatter {
  static success<T = null>(data: T | null = null, message = "Success", statusCode = 200) {
    return {
      success: true,
      message,
      data,
      statusCode,
      timestamp: new Date().toISOString(),
    };
  }

  static error(message = "Success", statusCode = 500, error: unknown = null) {
    return {
      success: false,
      message,
      error,
      statusCode,
      timestamp: new Date().toISOString(),
    };
  }

  static validation(error: unknown = null) {
    return {
      success: false,
      message: "Validation Error",
      error,
      statusCode: 400,
      timestamp: new Date().toISOString(),
    };
  }

  static paginated<T>(data: T | null = null, page: number, limit: number, total: number) {
    return {
      success: true,
      data,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
      timestamp: new Date().toISOString(),
    };
  }
}

export default ResponseFormatter;
