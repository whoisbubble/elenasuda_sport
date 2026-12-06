"use client";

import { Flashlight, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { makeBarcodeReader, paintBarcode, productCode } from "./barcode";

export function LiveBarcode({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const track = useRef<MediaStreamTrack>(null);
  const callback = useRef(onCode);
  const [status, setStatus] = useState("Открываем камеру…");
  const [error, setError] = useState("");
  const [hasTorch, setHasTorch] = useState(false);
  const [torch, setTorch] = useState(false);
  useEffect(() => { callback.current = onCode; }, [onCode]);

  useEffect(() => {
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    let stream: MediaStream | undefined;
    function stop() {
      closed = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((item) => item.stop());
      track.current = null;
    }
    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError("Камера недоступна. Загрузи фото или введи код вручную.");
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: {
          facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 960 },
        }});
        const element = video.current;
        if (closed || !element) { stop(); return; }
        track.current = stream.getVideoTracks()[0] ?? null;
        const capabilities = track.current?.getCapabilities?.() as (MediaTrackCapabilities & { torch?: boolean }) | undefined;
        setHasTorch(!!capabilities?.torch);
        element.srcObject = stream;
        await element.play();
        const reader = await makeBarcodeReader();
        if (closed) return;
        const canvas = document.createElement("canvas");
        const started = Date.now();
        let frame = 0;
        setStatus("Наведи рамку на штрихкод и держи упаковку ровно.");
        async function scan() {
          if (closed || !element) return;
          if (Date.now() - started > 45000) {
            stop();
            setHasTorch(false);
            setError("Камера остановлена. Попробуй ещё раз или используй фото.");
            return;
          }
          if (element.readyState >= 2 && element.videoWidth) {
            const attempt = frame++ % 4;
            paintBarcode(canvas, element, element.videoWidth, element.videoHeight, attempt < 2, 1000, attempt === 3 ? 1 : 0);
            const reading = await reader(canvas);
            if (closed) return;
            const code = reading && productCode(reading.value, reading.format);
            if (code) {
              stop();
              callback.current(code);
              return;
            }
          }
          timer = setTimeout(() => { void scan().catch(failed); }, 240);
        }
        await scan();
      } catch { failed(); }
    }
    function failed() {
      if (closed) return;
      stop();
      setHasTorch(false);
      setError("Не удалось использовать камеру. Проверь разрешение браузера или загрузи фото.");
    }
    void start();
    return stop;
  }, []);

  async function toggleTorch() {
    try {
      await track.current?.applyConstraints({ advanced: [{ torch: !torch } as MediaTrackConstraintSet] });
      setTorch(!torch);
    } catch { setHasTorch(false); }
  }

  return <div className="live-barcode">
    {!error && <div className="barcode-preview">
      <video ref={video} muted playsInline autoPlay aria-label="Изображение с камеры" />
      <span className="barcode-guide" aria-hidden="true" />
    </div>}
    <p role={error ? "alert" : "status"} className={error ? "error" : "field-note"}>{error || status}</p>
    <div className="barcode-actions">
      {hasTorch && <button className="secondary" type="button" aria-pressed={torch} onClick={toggleTorch}><Flashlight size={16} aria-hidden="true" /> Фонарик</button>}
      <button className="secondary" type="button" onClick={onClose}><X size={16} aria-hidden="true" /> Закрыть камеру</button>
    </div>
  </div>;
}
