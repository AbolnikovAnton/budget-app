"use client";

import { useEffect, useRef, useState, type FormEvent, type PointerEvent } from "react";
import { Camera, LoaderCircle, X } from "lucide-react";
import type { Language, Person } from "@/lib/domain";
import { translate } from "@/lib/i18n";
import { AVATAR_SIZE, AVATAR_SOURCE_MAX_BYTES, AVATAR_SOURCE_MAX_PIXELS, AVATAR_MAX_BYTES, avatarCrop, avatarUrl } from "@/lib/avatar";

export function ProfileAvatar({ name, src, className = "" }: { name: string; src?: string; className?: string }) {
  const [failed, setFailed] = useState("");
  return <span className={`avatar ${className}`} aria-hidden="true">{src && src !== failed ? <img src={src} alt="" onError={() => setFailed(src)} /> : name.trim()[0]?.toUpperCase() || "?"}</span>;
}

function renderCrop(image: HTMLImageElement, canvas: HTMLCanvasElement, zoom: number, x: number, y: number) {
  const { size, left, top } = avatarCrop(image.naturalWidth, image.naturalHeight, zoom, x, y);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("invalidAvatar");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, left, top, size, size, 0, 0, canvas.width, canvas.height);
}
async function croppedAvatar(image: HTMLImageElement, zoom: number, x: number, y: number) {
  const canvas = document.createElement("canvas"); canvas.width = AVATAR_SIZE; canvas.height = AVATAR_SIZE;
  renderCrop(image, canvas, zoom, x, y);
  for (const quality of [0.82, 0.72, 0.6, 0.48, 0.35, 0.25]) {
    for (const type of ["image/webp", "image/jpeg"]) {
      const data = canvas.toDataURL(type, quality);
      const base64 = data.split(",")[1] || "";
      const bytes = Math.floor(base64.length * 3 / 4) - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0);
      if (data.startsWith(`data:${type};base64,`) && bytes <= AVATAR_MAX_BYTES) return data;
    }
  }
  throw new Error("invalidAvatar");
}

export default function ProfileDialog({ user, language, initialAvatar, onClose, onSave }: {
  user: Person; language: Language; initialAvatar?: string; onClose: () => void;
  onSave: (name: string, avatar?: string | null) => Promise<void>;
}) {
  const t = (key: string) => translate(language, key);
  const [name, setName] = useState(user.name);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [remove, setRemove] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [position, setPosition] = useState({ x: .5, y: .5 });
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const drag = useRef<{ x: number; y: number; startX: number; startY: number } | null>(null);
  const oldAvatar = initialAvatar || avatarUrl(user.id, user.avatarVersion);

  useEffect(() => {
    const previouslyFocused = document.activeElement;
    const element = dialog.current;
    element?.showModal();
    return () => {
      generation.current++;
      if (element?.open) element.close();
      if (previouslyFocused instanceof HTMLElement && previouslyFocused.isConnected) previouslyFocused.focus();
    };
  }, []);
  useEffect(() => { if (image && canvas.current) { try { renderCrop(image, canvas.current, zoom, position.x, position.y); } catch { setError("invalidAvatar"); } } }, [image, zoom, position]);

  async function selectFile(file?: File) {
    if (!file) return;
    const request = ++generation.current;
    setError(""); setLoading(true);
    if (file.size > AVATAR_SOURCE_MAX_BYTES) { setError("avatarTooLarge"); setLoading(false); return; }
    const url = URL.createObjectURL(file);
    try {
      const candidate = new Image(); candidate.src = url;
      await candidate.decode();
      if (generation.current !== request) return;
      if (!candidate.naturalWidth || !candidate.naturalHeight || candidate.naturalWidth * candidate.naturalHeight > AVATAR_SOURCE_MAX_PIXELS) throw new Error("avatarTooLarge");
      setImage(candidate); setZoom(1); setPosition({ x: .5, y: .5 }); setRemove(false);
    } catch (issue) {
      if (generation.current === request) setError(issue instanceof Error && issue.message === "avatarTooLarge" ? "avatarTooLarge" : "invalidAvatar");
    } finally {
      URL.revokeObjectURL(url); if (generation.current === request) setLoading(false);
    }
  }
  function move(event: PointerEvent<HTMLCanvasElement>) {
    if (!drag.current || !image) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const crop = avatarCrop(image.naturalWidth, image.naturalHeight, zoom, position.x, position.y);
    const clamp = (n: number) => Math.max(0, Math.min(1, n));
    const dx = (event.clientX - drag.current.x) / rect.width * crop.size;
    const dy = (event.clientY - drag.current.y) / rect.height * crop.size;
    setPosition({ x: clamp(drag.current.startX - dx / Math.max(1, image.naturalWidth - crop.size)), y: clamp(drag.current.startY - dy / Math.max(1, image.naturalHeight - crop.size)) });
  }
  async function save(event: FormEvent) {
    event.preventDefault(); if (busy || loading) return;
    setBusy(true); setError("");
    try {
      const photo = image ? await croppedAvatar(image, zoom, position.x, position.y) : remove ? null : undefined;
      await onSave(name.trim(), photo);
      onClose();
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "connectionError");
    } finally { setBusy(false); }
  }

  return <dialog ref={dialog} className="budget-dialog profile-dialog" aria-labelledby="profile-title" onCancel={event => { if (busy) event.preventDefault(); else onClose(); }}>
    <div className="dialog-heading"><h2 id="profile-title">{t("editProfile")}</h2><button type="button" className="icon-button" disabled={busy} onClick={onClose} aria-label={t("close")}><X size={20}/></button></div>
    <form onSubmit={save}>
      <label className="field"><span>{t("displayName")}</span><input required maxLength={60} value={name} onChange={e => setName(e.target.value)} disabled={busy}/></label>
      <label className="field"><span>Email (Google)</span><input value={user.email} readOnly aria-readonly="true"/></label>
      <div className="profile-photo">
        <ProfileAvatar name={name} src={!remove && !image ? oldAvatar : undefined} className="profile-preview-avatar"/>
        <div className="profile-photo-actions">
          <button type="button" className="button secondary" onClick={() => input.current?.click()} disabled={busy || loading}><Camera size={16}/>{t("choosePhoto")}</button>
          <input ref={input} type="file" accept="image/*" hidden tabIndex={-1} aria-label={t("choosePhoto")} onChange={e => { const f=e.currentTarget.files?.[0]; e.currentTarget.value=""; void selectFile(f); }} disabled={busy || loading}/>
          {(oldAvatar || image) && !remove && <button type="button" className="quiet-button" disabled={busy || loading} onClick={() => { generation.current++; setRemove(true); setImage(null); }}>{t("removePhoto")}</button>}
        </div>
      </div>
      {loading && <p className="small muted" role="status">{t("loading")}</p>}
      {image && <section className="crop-editor" aria-label={t("cropPhoto")}>
        <h3>{t("cropPhoto")}</h3>
        <p className="small muted">{t("cropHelp")}</p>
        <canvas width={256} height={256} ref={canvas} className="crop-canvas" role="img" aria-label={language === "ru" ? "Предпросмотр обрезки фотографии" : "Photo crop preview"}
          onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); drag.current={x:e.clientX,y:e.clientY,startX:position.x,startY:position.y}; }} onPointerMove={move}
          onPointerUp={() => { drag.current=null; }} onPointerCancel={() => { drag.current=null; }}/>
        <label className="field crop-slider"><span>{t("photoZoom")}</span><input type="range" min={1} max={4} step={.05} value={zoom} onChange={e => setZoom(+e.target.value)}/></label>
        <label className="field crop-slider"><span>{t("photoHorizontal")}</span><input type="range" min={0} max={1} step={.01} value={position.x} onChange={e => setPosition(p=>({...p,x:+e.target.value}))}/></label>
        <label className="field crop-slider"><span>{t("photoVertical")}</span><input type="range" min={0} max={1} step={.01} value={position.y} onChange={e => setPosition(p=>({...p,y:+e.target.value}))}/></label>
        <p className="tiny muted">{t("photoSizeHelp")}</p>
      </section>}
      {error && <p className="form-error" role="alert">{t(error)}</p>}
      <div className="dialog-actions"><button type="button" className="button secondary" onClick={onClose} disabled={busy}>{t("cancel")}</button><button className="button primary" disabled={!name.trim() || busy || loading}>{busy && <LoaderCircle size={16} className="spinner"/>}{t("save")}</button></div>
    </form>
  </dialog>;
}
