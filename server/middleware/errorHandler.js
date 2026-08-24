import multer from "multer";

export class HttpError extends Error {
  constructor(status, message, code = "REQUEST_ERROR") {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
  }
}

export function asyncHandler(handler) {
  return function wrappedHandler(request, response, next) {
    Promise.resolve(handler(request, response, next)).catch(next);
  };
}

export function notFoundHandler(request, response) {
  response.status(404).json({
    error: {
      code: "NOT_FOUND",
      message: `No route matches ${request.method} ${request.originalUrl}.`,
    },
  });
}

export function errorHandler(error, request, response, next) {
  if (response.headersSent) {
    next(error);
    return;
  }

  let status = error.status || error.statusCode || 500;
  let code = error.code || "INTERNAL_ERROR";
  let message = error.message || "An unexpected error occurred.";

  if (error instanceof multer.MulterError) {
    status = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
    code = error.code;
    message = error.code === "LIMIT_FILE_SIZE" ? "PDF files must be 20 MB or smaller." : error.message;
  }

  if (status >= 500) {
    console.error(error);
    if (process.env.NODE_ENV === "production") message = "An unexpected server error occurred.";
  }

  response.status(status).json({ error: { code, message } });
}
