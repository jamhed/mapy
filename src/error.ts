// Why: the es2020 lib types Error without ErrorOptions; Node >= 16.9 accepts { cause }.
const ErrorWithOptions: new (message: string, options?: { cause?: unknown }) => Error = Error;

/**
 * A mapy.cz call that failed: HTTP error, an error `status` in the reply (e.g. 404 for a removed POI),
 * an FRPC fault (`status` is its fault code, `statusMessage` its fault message), or status 0 for a request
 * that could not be built or sent, or a reply that could not be decoded or lacks the expected data.
 */
export class MapyError extends ErrorWithOptions {
  declare readonly cause?: unknown;
  readonly method: string;
  readonly status: number;
  readonly statusMessage: string;
  constructor(
    method: string,
    status: number,
    statusMessage: string,
    options?: { cause?: unknown }
  ) {
    super(`mapy.cz ${method}: ${status} ${statusMessage}`.trim(), options);
    this.name = 'MapyError';
    this.method = method;
    this.status = status;
    this.statusMessage = statusMessage;
  }
}
