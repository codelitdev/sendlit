"use client";

export class ApiError extends Error {
  status: number;
  /** The response body, for errors that carry more than a code. */
  body?: unknown;
  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.status = status;
    this.body = body;
    this.name = "ApiError";
  }
}
