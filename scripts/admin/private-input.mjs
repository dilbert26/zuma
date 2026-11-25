/** Errores controlados: nunca incluir entradas ni errores originales del terminal. */
export class PrivateInputError extends Error {
  constructor(reason) {
    super("Entrada privada no disponible");
    this.reason = reason;
  }
}

/**
 * Un solo lector raw para todas las preguntas. Conserva líneas completas y CR/LF
 * entre bloques; no usa el portapapeles ni descarta eventos de teclado ambiguos.
 */
export function createPrivateInput(input, output) {
  if (!input.isTTY || !output.isTTY || typeof input.setRawMode !== "function") {
    throw new PrivateInputError("interactive_terminal_required");
  }
  if (["data", "readable", "keypress"].some((event) => input.listenerCount(event) !== 0)) {
    throw new PrivateInputError("input_already_consumed");
  }
  const wasRaw = input.isRaw === true;
  const wasFlowing = input.readableFlowing === true;
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let incompleteBytes = 0;
  let pending,
    timer,
    fatal,
    value = "",
    lineError,
    escape = "";
  let swallowLF = false,
    pasting = false,
    closed = false;
  const lines = [];

  function fail(reason) {
    fatal = new PrivateInputError(reason);
    value = "";
    lines.length = 0;
    clearTimeout(timer);
    if (pending) {
      const request = pending;
      pending = undefined;
      request.reject(fatal);
    }
  }
  function rejectLine(reason) {
    if (!lineError) {
      output.write("\nEntrada rechazada. Pulse Enter para reintentar o Ctrl+C para cancelar.\n");
    }
    lineError = reason;
    value = "";
  }
  function deliver() {
    if (!pending || !lines.length || pasting || escape || fatal) {
      return;
    }
    const line = lines.shift();
    const request = pending;
    pending = undefined;
    clearTimeout(timer);
    output.write("\n");
    if (line.reason) {
      request.reject(new PrivateInputError(line.reason));
    } else if (line.value.length > request.maximum) {
      request.reject(new PrivateInputError(request.overflowReason));
    } else {
      request.resolve(line.value);
    }
  }
  function accept(character) {
    if (escape) {
      escape += character;
      if (!["\u001b[200~", "\u001b[201~"].some((s) => s.startsWith(escape))) {
        fail("input_key_unsupported");
      } else if (escape === "\u001b[200~") {
        if (pasting) {
          fail("input_paste_invalid");
        }
        pasting = true;
        escape = "";
      } else if (escape === "\u001b[201~") {
        if (!pasting) {
          fail("input_paste_invalid");
        }
        pasting = false;
        escape = "";
      }
      return;
    }
    if (swallowLF && character === "\n") {
      swallowLF = false;
      return;
    }
    swallowLF = false;
    if (character === "\u0003" || character === "\u0004") {
      fail("input_cancelled");
    } else if (character === "\u001b") {
      escape = character;
    } else if (character === "\r" || character === "\n") {
      swallowLF = character === "\r";
      lines.push({ value, reason: lineError });
      value = "";
      lineError = undefined;
      if (lines.length > 4) {
        fail("input_buffer_limit");
      }
    } else if (character === "\u0015" && !pasting) {
      // Ctrl+U es una edición expresa del operador; nunca normalización automática.
      value = "";
      lineError = undefined;
      output.write("\nCampo borrado. Vuelva a introducirlo sin eco.\n");
    } else if ((character === "\b" || character === "\u007f") && !pasting) {
      if (!lineError) {
        value = Array.from(value).slice(0, -1).join("");
      }
    } else if (character === "\u0016" && !pasting) {
      rejectLine("input_paste_shortcut_unsupported");
    } else if (/[\x00-\x1f\x7f]/.test(character)) {
      rejectLine("input_control_unsupported");
    } else if (!lineError) {
      // Límite de memoria incluso cuando se pegan futuras respuestas por adelantado.
      if (value.length + character.length > 256) {
        rejectLine("input_too_long");
      } else {
        value += character;
      }
    }
  }
  function data(chunk) {
    if (closed || fatal) {
      return;
    }
    try {
      if (!(chunk instanceof Uint8Array) || chunk.length > 8192) {
        fail("input_buffer_limit");
        return;
      }
      const text = decoder.decode(chunk, { stream: true });
      incompleteBytes += chunk.length - Buffer.byteLength(text, "utf8");
      for (const character of text) {
        accept(character);
        if (fatal) {
          return;
        }
      }
      // Entregar solo después de procesar el bloque completo, sin perder su resto.
      deliver();
    } catch {
      fail("input_encoding_or_terminal_error");
    }
  }
  const ended = () => fail("input_ended");
  const errored = () => fail("input_terminal_error");
  const cancelled = () => fail("input_cancelled");
  function close() {
    if (closed) {
      return;
    }
    closed = true;
    clearTimeout(timer);
    if (pending) {
      pending.reject(new PrivateInputError("input_cancelled"));
      pending = undefined;
    }
    value = "";
    lines.length = 0;
    input.removeListener("data", data);
    input.removeListener("end", ended);
    input.removeListener("error", errored);
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
      process.removeListener(signal, cancelled);
    }
    input.setRawMode(wasRaw);
    if (!wasFlowing) {
      input.pause();
    }
  }
  try {
    input.setRawMode(true);
    if (input.isRaw !== true) {
      throw new Error();
    }
    input.on("data", data);
    input.once("end", ended);
    input.once("error", errored);
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
      process.once(signal, cancelled);
    }
    input.resume();
  } catch {
    close();
    throw new PrivateInputError("input_terminal_error");
  }
  return {
    readLine(prompt, maximum = 256, timeoutMs = 120000, overflowReason = "input_too_long") {
      if (closed || fatal) {
        return Promise.reject(fatal || new PrivateInputError("input_cancelled"));
      }
      if (pending) {
        return Promise.reject(new PrivateInputError("input_request_overlap"));
      }
      return new Promise((resolve, reject) => {
        pending = { resolve, reject, maximum, overflowReason };
        timer = setTimeout(() => fail("input_timed_out"), timeoutMs);
        try {
          output.write(prompt);
          deliver();
        } catch {
          fail("input_terminal_error");
        }
      });
    },
    hasBufferedInput: () =>
      lines.length > 0 || value.length > 0 || Boolean(escape) || pasting || incompleteBytes > 0,
    assertComplete() {
      if (fatal) {
        throw fatal;
      }
      if (lines.length || value || escape || pasting || lineError || pending) {
        throw new PrivateInputError("input_unexpected_remainder");
      }
      try {
        if (decoder.decode()) {
          throw new Error();
        }
      } catch {
        throw new PrivateInputError("input_encoding_or_terminal_error");
      }
    },
    close,
  };
}

/** Compatibilidad para ensayos de una sola pregunta; la CLI comparte un lector. */
export async function readHiddenLine(input, output, prompt, maximum = 256, timeoutMs = 120000) {
  const reader = createPrivateInput(input, output);
  try {
    const result = await reader.readLine(prompt, maximum, timeoutMs);
    reader.assertComplete();
    return result;
  } finally {
    reader.close();
  }
}
