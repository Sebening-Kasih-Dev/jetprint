/** Error yang membawa status HTTP; dipetakan langsung oleh error handler server. */
export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class QueueFullError extends HttpError {
  constructor() {
    super(503, 'Antrean cetak penuh, coba lagi sebentar');
  }
}

export class QueuePausedError extends HttpError {
  constructor() {
    super(503, 'JetPrint sedang memperbarui aplikasi, coba lagi sebentar');
  }
}

export class PrintTimeoutError extends HttpError {
  constructor() {
    super(504, 'Waktu cetak habis');
  }
}

export class UnknownPrinterError extends HttpError {
  constructor(name: string) {
    super(422, `Printer "${name}" tidak ditemukan`);
  }
}
