/** =========================================================
 *  1) CONFIGURACIÓN AZURE (OBLIGATORIO RELLENAR)
 *  ---------------------------------------------------------
 *  Pon aquí tu endpoint y key del recurso Face.
 *  Ejemplo endpoint:
 *    https://TU-RECURSO.cognitiveservices.azure.com
 *  ========================================================= */
const AZURE_ENDPOINT =
	"ENDPOINT"; // <-- CAMBIA ESTO
const AZURE_KEY =
	"API_KEY"; // <-- CAMBIA ESTO

/**
 * Versión REST.
 * En muchos recursos funciona /face/v1.0/...
 * Si tu recurso exige v1.2, cambia a "v1.2" y revisa rutas si aplica.
 */
const FACE_API_VERSION = "v1.0";

/**
 * PersonGroup donde guardaremos a los socios.
 * Debe ser estable (no lo cambies si ya has registrado gente en Azure).
 */
const PERSON_GROUP_ID = "gym-members-demo";

/**
 * recognitionModel: recomendado "recognition_04" en la mayoría de casos modernos.
 * Si tu tenant/recurso no lo soporta, prueba "recognition_03".
 */
const RECOGNITION_MODEL = "recognition_04";

/** Umbrales del demo (ajustables) */
const IDENTIFY_MIN_CONFIDENCE = 0.6; // candidato mínimo
const VERIFY_MIN_CONFIDENCE = 0.55; // verificación mínima (si se usa Verify)

/** =========================================================
 *  2) CAPACIDADES (REQUISITO)
 *  ========================================================= */
const ROOMS = [
	{ id: "musculacion", name: "Sala Musculación", capacity: 20 },
	{ id: "fitness", name: "Sala Fitness", capacity: 15 },
	{ id: "piscina", name: "Piscina", capacity: 24 },
	{ id: "cycling", name: "Sala Cycling", capacity: 10 },
	{ id: "cafeteria", name: "Cafetería", capacity: 40 },
];

/** =========================================================
 *  3) STORAGE (localStorage)
 *  ---------------------------------------------------------
 *  Estructura:
 *   gym.members: [
 *     { localId, personId, name, note, createdAt }
 *   ]
 *   gym.state: {
 *     insideByPersonId: {
 *       [personId]: {
 *         inGym: boolean,
 *         entryAt: ISO,
 *         exitAt: ISO|null,
 *         moodEntry: string|null,
 *         moodExit: string|null,
 *         currentRoomId: string|null,
 *         roomEnterAt: ISO|null,
 *         guestsInside: number,
 *         roomHistory: [{roomId, enterAt, exitAt, durationSec}]
 *       }
 *     },
 *     guestUsageByMonth: { [personId]: { [yyyy-mm]: number } },
 *     logs: [{ts, title, subtitle}]
 *   }
 * ========================================================= */
const LS_KEYS = {
	members: "gym.members",
	state: "gym.state",
};

function nowISO() {
	return new Date().toISOString();
}
function fmtLocal(dtISO) {
	const d = new Date(dtISO);
	return d.toLocaleString();
}
function monthKey(d = new Date()) {
	const yyyy = d.getFullYear();
	const mm = String(d.getMonth() + 1).padStart(2, "0");
	return `${yyyy}-${mm}`;
}

function loadJSON(key, fallback) {
	try {
		const raw = localStorage.getItem(key);
		if (!raw) return fallback;
		return JSON.parse(raw);
	} catch {
		return fallback;
	}
}
function saveJSON(key, value) {
	localStorage.setItem(key, JSON.stringify(value));
}

function getMembers() {
	return loadJSON(LS_KEYS.members, []);
}
function setMembers(members) {
	saveJSON(LS_KEYS.members, members);
}

function getState() {
	const fallback = {
		insideByPersonId: {},
		guestUsageByMonth: {},
		logs: [],
	};
	return loadJSON(LS_KEYS.state, fallback);
}
function setState(state) {
	saveJSON(LS_KEYS.state, state);
}

function pushLog(title, subtitle) {
	const state = getState();
	state.logs.unshift({ ts: nowISO(), title, subtitle });
	state.logs = state.logs.slice(0, 12);
	setState(state);
}

/** =========================================================
 *  4) UI HELPERS
 *  ========================================================= */
const $ = (id) => document.getElementById(id);

function showToast(type, title, msg) {
	const el = $("toast");
	el.className = `toast show ${type}`;
	el.innerHTML = `
    <div class="toastTitle">${escapeHTML(title)}</div>
    <div class="toastMsg">${escapeHTML(msg)}</div>
  `;
	clearTimeout(showToast._t);
	showToast._t = setTimeout(() => {
		el.className = "toast";
		el.innerHTML = "";
	}, 3200);
}
function escapeHTML(s) {
	return String(s).replace(
		/[&<>"']/g,
		(c) =>
			({
				"&": "&amp;",
				"<": "&lt;",
				">": "&gt;",
				'"': "&quot;",
				"'": "&#039;",
			})[c],
	);
}

function setActiveNav(route) {
	document.querySelectorAll(".navLink").forEach((a) => {
		a.classList.toggle("active", a.dataset.route === route);
	});
}
function showView(route) {
	const map = {
		dashboard: "view-dashboard",
		scan: "view-scan",
		register: "view-register",
		settings: "view-settings",
	};
	Object.values(map).forEach((id) => $(id).classList.add("hidden"));
	$(map[route] || map.dashboard).classList.remove("hidden");
	setActiveNav(route);
}

/** =========================================================
 *  5) CAMERA (scan y registro)
 *  ========================================================= */
async function startCamera(videoEl) {
	const constraints = {
		audio: false,
		video: {
			facingMode: "user",
			width: { ideal: 1280 },
			height: { ideal: 720 },
		},
	};
	const stream = await navigator.mediaDevices.getUserMedia(constraints);
	videoEl.srcObject = stream;
	await videoEl.play();
	return stream;
}
function stopCamera(videoEl) {
	const stream = videoEl.srcObject;
	if (stream && stream.getTracks) {
		stream.getTracks().forEach((t) => t.stop());
	}
	videoEl.srcObject = null;
}

function captureToBlob(videoEl, canvasEl, quality = 0.92) {
	const w = videoEl.videoWidth;
	const h = videoEl.videoHeight;
	if (!w || !h) throw new Error("La cámara aún no está lista.");
	canvasEl.width = w;
	canvasEl.height = h;
	const ctx = canvasEl.getContext("2d");
	ctx.drawImage(videoEl, 0, 0, w, h);

	return new Promise((resolve) => {
		canvasEl.toBlob((blob) => resolve(blob), "image/jpeg", quality);
	});
}

/** =========================================================
 *  6) AZURE FACE API (REST) - fetch helpers
 *  ---------------------------------------------------------
 *  Headers: Ocp-Apim-Subscription-Key
 *  Content:
 *   - Detect: binary octet-stream
 *   - Create group/person: JSON
 *   - Add face: binary octet-stream
 * ========================================================= */
function azureUrl(path, query = {}) {
	const base = AZURE_ENDPOINT.replace(/\/+$/, "");
	const url = new URL(`${base}${path}`);
	Object.entries(query).forEach(([k, v]) => url.searchParams.set(k, v));
	return url.toString();
}

async function azureFetch(
	path,
	{ method = "GET", headers = {}, body = null, query = {} } = {},
) {
	if (!AZURE_ENDPOINT.includes("http") || AZURE_KEY === "YOUR_AZURE_FACE_KEY") {
		throw new Error("Configura AZURE_ENDPOINT y AZURE_KEY en app.js");
	}
	const res = await fetch(azureUrl(path, query), {
		method,
		headers: {
			"Ocp-Apim-Subscription-Key": AZURE_KEY,
			...headers,
		},
		body,
	});

	// Azure suele devolver JSON en errores con {error:{code,message}}
	const text = await res.text();
	let data = null;
	try {
		data = text ? JSON.parse(text) : null;
	} catch {
		data = text;
	}

	if (!res.ok) {
		const msg =
			data && data.error && data.error.message
				? data.error.message
				: typeof data === "string"
					? data
					: res.statusText;
		const code =
			data && data.error && data.error.code
				? data.error.code
				: String(res.status);
		const err = new Error(`Azure Face API: ${code} · ${msg}`);
		err._azure = { status: res.status, data };
		throw err;
	}
	return data;
}

/** Detect: devuelve faceId + faceAttributes.emotion */
async function faceDetect(imageBlob) {
	// Face Detect: POST /face/v1.0/detect
	// returnFaceId=true, returnFaceAttributes=emotion
	return azureFetch(`/face/${FACE_API_VERSION}/detect`, {
		method: "POST",
		headers: {
			"Content-Type": "application/octet-stream",
		},
		query: {
			returnFaceId: "true",
			recognitionModel: RECOGNITION_MODEL,
			detectionModel: "detection_03",
		},
		body: imageBlob,
	});
}

/** Identify: faceId -> candidate personId */
async function faceIdentify(faceId) {
	// POST /face/v1.0/identify
	return azureFetch(`/face/${FACE_API_VERSION}/identify`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			personGroupId: PERSON_GROUP_ID,
			faceIds: [faceId],
			maxNumOfCandidatesReturned: 1,
			confidenceThreshold: IDENTIFY_MIN_CONFIDENCE,
		}),
	});
}

/** Verify: faceId + personId + personGroupId */
async function faceVerify(faceId, personId) {
	// POST /face/v1.0/verify
	return azureFetch(`/face/${FACE_API_VERSION}/verify`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			faceId,
			personId,
			personGroupId: PERSON_GROUP_ID,
		}),
	});
}

/** Create/Init PersonGroup (idempotente) */
async function ensurePersonGroup() {
	// PUT /face/v1.0/persongroups/{personGroupId}
	// Si existe, Azure puede devolver 409 en algunos casos; lo tratamos como OK.
	try {
		await azureFetch(
			`/face/${FACE_API_VERSION}/persongroups/${encodeURIComponent(PERSON_GROUP_ID)}`,
			{
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					name: "Gym Members",
					userData: "SPA demo (localStorage)",
					recognitionModel: RECOGNITION_MODEL,
				}),
			},
		);
		return { created: true };
	} catch (e) {
		// Si ya existe, normalmente devuelve 409 o error similar
		if (
			e._azure &&
			(e._azure.status === 409 || String(e.message).includes("PersonGroup"))
		) {
			return { created: false };
		}
		throw e;
	}
}

/** Create person */
async function createPerson(name, userData = "") {
	// POST /face/v1.0/persongroups/{personGroupId}/persons
	const data = await azureFetch(
		`/face/${FACE_API_VERSION}/persongroups/${encodeURIComponent(PERSON_GROUP_ID)}/persons`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				name,
				userData,
			}),
		},
	);
	return data.personId;
}

/** Add face to person */
async function addPersonFace(personId, imageBlob) {
	// POST /face/v1.0/persongroups/{personGroupId}/persons/{personId}/persistedFaces
	return azureFetch(
		`/face/${FACE_API_VERSION}/persongroups/${encodeURIComponent(PERSON_GROUP_ID)}/persons/${encodeURIComponent(personId)}/persistedFaces`,
		{
			method: "POST",
			headers: { "Content-Type": "application/octet-stream" },
			query: {
				detectionModel: "detection_03",
			},
			body: imageBlob,
		},
	);
}

/** Train group */
async function trainPersonGroup() {
	// POST /face/v1.0/persongroups/{personGroupId}/train
	await azureFetch(
		`/face/${FACE_API_VERSION}/persongroups/${encodeURIComponent(PERSON_GROUP_ID)}/train`,
		{
			method: "POST",
		},
	);
}

/** =========================================================
 *  7) EMOTION (predominante)
 *  ---------------------------------------------------------
 *  Face Detect devuelve faceAttributes.emotion con scores.
 * ========================================================= */
function predominantEmotion(emotionObj) {
	if (!emotionObj || typeof emotionObj !== "object") return "unknown";
	let best = { k: "unknown", v: -1 };
	for (const [k, v] of Object.entries(emotionObj)) {
		if (typeof v === "number" && v > best.v) best = { k, v };
	}
	return best.k;
}

/** =========================================================
 *  8) BUSINESS LOGIC
 *  ========================================================= */
function getInsideRecord(personId) {
	const state = getState();
	return state.insideByPersonId[personId] || null;
}
function setInsideRecord(personId, record) {
	const state = getState();
	state.insideByPersonId[personId] = record;
	setState(state);
}

function roomOccupancy(roomId) {
	const state = getState();
	let members = 0;
	let guests = 0;
	for (const rec of Object.values(state.insideByPersonId)) {
		if (rec && rec.inGym && rec.currentRoomId === roomId) {
			members += 1;
			guests += rec.guestsInside || 0;
		}
	}
	return { members, guests, total: members + guests };
}

function gymTotals() {
	const state = getState();
	let membersInside = 0;
	let guestsInside = 0;
	for (const rec of Object.values(state.insideByPersonId)) {
		if (rec && rec.inGym) {
			membersInside += 1;
			guestsInside += rec.guestsInside || 0;
		}
	}
	return {
		membersInside,
		guestsInside,
		totalInside: membersInside + guestsInside,
	};
}

function canAddGuest(personId) {
	const state = getState();
	const mKey = monthKey();
	if (!state.guestUsageByMonth[personId])
		state.guestUsageByMonth[personId] = {};
	const used = state.guestUsageByMonth[personId][mKey] || 0;
	return { ok: used < 2, used, left: Math.max(0, 2 - used), month: mKey };
}

function addGuestUsage(personId) {
	const state = getState();
	const mKey = monthKey();
	if (!state.guestUsageByMonth[personId])
		state.guestUsageByMonth[personId] = {};
	state.guestUsageByMonth[personId][mKey] =
		(state.guestUsageByMonth[personId][mKey] || 0) + 1;
	setState(state);
}

function durationSec(isoStart, isoEnd) {
	const a = new Date(isoStart).getTime();
	const b = new Date(isoEnd).getTime();
	return Math.max(0, Math.round((b - a) / 1000));
}

function moodLabel(m) {
	const map = {
		anger: "enfado",
		contempt: "desprecio",
		disgust: "asco",
		fear: "miedo",
		happiness: "felicidad",
		neutral: "neutral",
		sadness: "tristeza",
		surprise: "sorpresa",
		unknown: "desconocida",
	};
	return map[m] || m;
}

/** Entrada al gimnasio */
function processEntry(member, mood) {
	const personId = member.personId;
	const existing = getInsideRecord(personId);

	if (existing && existing.inGym) {
		return { ok: false, msg: "Este socio ya está dentro del gimnasio." };
	}

	const rec = {
		inGym: true,
		entryAt: nowISO(),
		exitAt: null,
		moodEntry: mood,
		moodExit: null,
		currentRoomId: null,
		roomEnterAt: null,
		guestsInside: 0,
		roomHistory: [],
	};
	setInsideRecord(personId, rec);

	pushLog("Entrada", `${member.name} · emoción: ${moodLabel(mood)}`);
	return { ok: true, rec };
}

/** Movimiento de sala */
function processMove(member, moodIgnored, targetRoomId) {
	const personId = member.personId;
	const rec = getInsideRecord(personId);

	if (!rec || !rec.inGym) {
		return {
			ok: false,
			msg: "Este socio no está dentro. Haz Entrada primero.",
		};
	}

	// Validar aforo del destino (contando guests del socio también)
	const room = ROOMS.find((r) => r.id === targetRoomId);
	if (!room) return { ok: false, msg: "Sala destino inválida." };

	const occ = roomOccupancy(targetRoomId);
	const incoming = 1 + (rec.guestsInside || 0);
	if (occ.total + incoming > room.capacity) {
		return {
			ok: false,
			msg: `Aforo completo en ${room.name}. (${occ.total}/${room.capacity})`,
		};
	}

	const now = nowISO();

	// cerrar sala anterior si existía
	if (rec.currentRoomId && rec.roomEnterAt) {
		const dur = durationSec(rec.roomEnterAt, now);
		rec.roomHistory.push({
			roomId: rec.currentRoomId,
			enterAt: rec.roomEnterAt,
			exitAt: now,
			durationSec: dur,
		});
	}

	rec.currentRoomId = targetRoomId;
	rec.roomEnterAt = now;

	setInsideRecord(personId, rec);

	pushLog("Movimiento", `${member.name} → ${room.name}`);
	return { ok: true, rec };
}

/** Salida del gimnasio */
function processExit(member, moodExit) {
	const personId = member.personId;
	const rec = getInsideRecord(personId);

	if (!rec || !rec.inGym) {
		return {
			ok: false,
			msg: "Este socio no está dentro. No se puede marcar salida.",
		};
	}

	const now = nowISO();

	// cerrar sala actual si hay
	if (rec.currentRoomId && rec.roomEnterAt) {
		const dur = durationSec(rec.roomEnterAt, now);
		rec.roomHistory.push({
			roomId: rec.currentRoomId,
			enterAt: rec.roomEnterAt,
			exitAt: now,
			durationSec: dur,
		});
	}

	rec.inGym = false;
	rec.exitAt = now;
	rec.moodExit = moodExit;
	rec.currentRoomId = null;
	rec.roomEnterAt = null;

	const totalSec = durationSec(rec.entryAt, rec.exitAt);

	// Reset guests inside (salen con el socio)
	const guests = rec.guestsInside || 0;
	rec.guestsInside = 0;

	setInsideRecord(personId, rec);

	pushLog(
		"Salida",
		`${member.name} · ${fmtDuration(totalSec)} · invitados: ${guests} · ánimo: ${moodLabel(rec.moodEntry)} → ${moodLabel(moodExit)}`,
	);

	return { ok: true, rec, totalSec, guests };
}

function fmtDuration(totalSec) {
	const h = Math.floor(totalSec / 3600);
	const m = Math.floor((totalSec % 3600) / 60);
	const s = totalSec % 60;
	const hh = h > 0 ? `${h}h ` : "";
	const mm = `${m}m`;
	const ss = ` ${s}s`;
	return `${hh}${mm}${ss}`.trim();
}

/** =========================================================
 *  9) IDENTIDAD: detectar -> identificar -> (opcional verify)
 *  ========================================================= */

async function getPerson(personId) {
	return azureFetch(
		`/face/${FACE_API_VERSION}/persongroups/${encodeURIComponent(PERSON_GROUP_ID)}/persons/${encodeURIComponent(personId)}`
	);
}

async function recognizeMemberFromBlob(imageBlob) {
	const detected = await faceDetect(imageBlob);

	if (!Array.isArray(detected) || detected.length === 0) {
		throw new Error("No se detectó ninguna cara. Intenta de nuevo.");
	}
	// si hay varias caras, cogemos la primera (demo)
	const face = detected[0];
	const faceId = face.faceId;
	const mood = predominantEmotion(face.faceAttributes?.emotion);

	const identifyRes = await faceIdentify(faceId);
	const first = Array.isArray(identifyRes) ? identifyRes[0] : null;

	const candidate = first?.candidates?.[0];
	if (!candidate || !candidate.personId) {
		const err = new Error(
			"Cara no reconocida (Identify no devolvió candidatos).",
		);
		err.code = "NOT_RECOGNIZED";
		throw err;
	}
	const personId = candidate.personId;
	const confidence = candidate.confidence ?? 0;

	// Verify adicional para robustez
	const verifyRes = await faceVerify(faceId, personId);
	const verifyOk =
		!!verifyRes?.isIdentical &&
		(verifyRes?.confidence ?? 0) >= VERIFY_MIN_CONFIDENCE;

	if (!verifyOk) {
		const err = new Error(
			"Reconocido con baja confianza (Verify). Reintenta con mejor luz.",
		);
		err.code = "LOW_CONFIDENCE";
		throw err;
	}

	const members = getMembers();
	let member = members.find(m => m.personId === personId);

	if (!member) {
		// ✅ recuperar datos desde Azure y crear perfil local
		const p = await getPerson(personId);

		member = {
			localId: randomId(),
			personId,
			name: p?.name || "Socio",
			note: p?.userData || "",
			createdAt: nowISO(),
		};

		members.push(member);
		setMembers(members);

		pushLog("Sync", `Socio importado desde Azure: ${member.name}`);
	}
	return { member, mood, confidence, faceId, verifyRes };

}

/** =========================================================
 * 10) ROUTER simple (hash)
 * ========================================================= */
function currentRoute() {
	const h = location.hash || "#/dashboard";
	const m = h.match(/^#\/([a-z]+)/i);
	return m && m[1] ? m[1].toLowerCase() : "dashboard";
}

window.addEventListener("hashchange", () => {
	const r = currentRoute();
	showView(r);
});

/** =========================================================
 * 11) DASHBOARD render
 * ========================================================= */
function renderRooms() {
	const wrap = $("roomsList");
	wrap.innerHTML = "";

	for (const room of ROOMS) {
		const occ = roomOccupancy(room.id);
		const isFull = occ.total >= room.capacity;

		const row = document.createElement("div");
		row.className = "roomRow";
		row.innerHTML = `
      <div>
        <div style="font-weight:900">${escapeHTML(room.name)}</div>
        <div class="small muted">${occ.total}/${room.capacity} (socios ${occ.members} · invitados ${occ.guests})</div>
      </div>
      <div class="badge ${isFull ? "full" : ""}">${isFull ? "COMPLETA" : "OK"}</div>
    `;
		wrap.appendChild(row);
	}
}

function renderKPIs() {
	const t = gymTotals();
	$("kpiMembersInside").textContent = String(t.membersInside);
	$("kpiGuestsInside").textContent = String(t.guestsInside);
	$("kpiTotalInside").textContent = String(t.totalInside);
}

function renderRecentLog() {
	const wrap = $("recentLog");
	const state = getState();
	const logs = state.logs || [];

	if (!logs.length) {
		wrap.innerHTML = `<div class="muted small">Aún no hay acciones.</div>`;
		return;
	}
	wrap.innerHTML = "";
	logs.forEach((item) => {
		const el = document.createElement("div");
		el.className = "logItem";
		el.innerHTML = `
      <div class="t">${escapeHTML(item.title)} · <span class="mono small muted">${escapeHTML(fmtLocal(item.ts))}</span></div>
      <div class="s">${escapeHTML(item.subtitle)}</div>
    `;
		wrap.appendChild(el);
	});
}

function renderDashboard() {
	renderKPIs();
	renderRooms();
	renderRecentLog();
}

/** =========================================================
 * 12) REGISTER UI + acción
 * ========================================================= */
function renderMembersList() {
	const wrap = $("membersList");
	const members = getMembers();

	if (!members.length) {
		wrap.innerHTML = `<div class="muted small">No hay socios guardados aún.</div>`;
		return;
	}

	const state = getState();

	wrap.innerHTML = "";
	for (const m of members) {
		const rec = state.insideByPersonId[m.personId];
		const status = rec?.inGym ? "Dentro" : "Fuera";
		const room = rec?.currentRoomId
			? ROOMS.find((r) => r.id === rec.currentRoomId)?.name || rec.currentRoomId
			: "—";
		const mk = monthKey();
		const used = state.guestUsageByMonth?.[m.personId]?.[mk] || 0;

		const row = document.createElement("div");
		row.className = "memberRow";
		row.innerHTML = `
      <div>
        <div class="memberName">${escapeHTML(m.name)}</div>
        <div class="memberMeta">
          ${escapeHTML(status)} · Sala: ${escapeHTML(room)} · Invitados mes: ${used}/2
        </div>
      </div>
      <div class="memberRight">
        <span class="badge">${escapeHTML(new Date(m.createdAt).toLocaleDateString())}</span>
      </div>
    `;
		wrap.appendChild(row);
	}
}

/** =========================================================
 * 13) SCAN UI state
 * ========================================================= */
const ScanMode = {
	mode: "entry", // entry | move | exit
	lastRecognized: null, // { member, mood, confidence }
	cameraStream: null,
};

function setMode(mode) {
	ScanMode.mode = mode;
	ScanMode.lastRecognized = null;
	$("btnAddGuest").disabled = true;

	document
		.querySelectorAll(".segBtn")
		.forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
	$("movePanel").classList.toggle("hidden", mode !== "move");

	$("scanResult").innerHTML =
		`<div class="muted">Listo para escanear (${escapeHTML(mode)}).</div>`;
}

function fillRoomSelect() {
	const sel = $("roomSelect");
	sel.innerHTML = "";
	ROOMS.forEach((r) => {
		const opt = document.createElement("option");
		opt.value = r.id;
		opt.textContent = `${r.name} (${r.capacity})`;
		sel.appendChild(opt);
	});
}

/** =========================================================
 * 14) GUEST logic (máx 2/mes)
 * ========================================================= */
function addGuestForRecognized() {
	const recognized = ScanMode.lastRecognized;
	if (!recognized) return;

	const personId = recognized.member.personId;
	const rec = getInsideRecord(personId);

	if (!rec || !rec.inGym) {
		showToast("error", "No permitido", "El socio no está dentro del gimnasio.");
		return;
	}

	const q = canAddGuest(personId);
	if (!q.ok) {
		showToast(
			"error",
			"Sin invitaciones",
			`Límite mensual alcanzado (${q.used}/2) para ${q.month}.`,
		);
		return;
	}

	// Aumenta invitados dentro y también cuenta para el mes
	rec.guestsInside = (rec.guestsInside || 0) + 1;
	setInsideRecord(personId, rec);
	addGuestUsage(personId);

	pushLog(
		"Invitado",
		`${recognized.member.name} añadió invitado · ${q.left - 1} restantes este mes`,
	);
	showToast(
		"success",
		"Invitado añadido",
		`Quedan ${q.left - 1} invitaciones este mes.`,
	);
	renderDashboard();
}

/** =========================================================
 * 15) EXIT summary UI
 * ========================================================= */
function renderExitSummary({ member, rec, totalSec, guests }) {
	const entryMood = rec.moodEntry || "unknown";
	const exitMood = rec.moodExit || "unknown";

	// Resumen salas
	const lines = (rec.roomHistory || []).map((h) => {
		const name = ROOMS.find((r) => r.id === h.roomId)?.name || h.roomId;
		return `• ${name}: ${fmtDuration(h.durationSec)}`;
	});

	$("exitSummary").innerHTML = `
    <div style="font-weight:900">${escapeHTML(member.name)}</div>
    <div class="small muted">Entrada: ${escapeHTML(fmtLocal(rec.entryAt))}</div>
    <div class="small muted">Salida: ${escapeHTML(fmtLocal(rec.exitAt))}</div>
    <div class="divider"></div>
    <div><b>Tiempo total:</b> ${escapeHTML(fmtDuration(totalSec))}</div>
    <div><b>Invitados (salieron con él):</b> ${guests}</div>
    <div class="divider"></div>
    <div><b>Ánimo:</b> ${escapeHTML(moodLabel(entryMood))} → ${escapeHTML(moodLabel(exitMood))}</div>
    <div class="divider"></div>
    <div><b>Tiempo por sala:</b></div>
    <div class="small mono" style="white-space:pre-wrap">${escapeHTML(lines.length ? lines.join("\n") : "—")}</div>
  `;
}

/** =========================================================
 * 16) MAIN ACTION: scan + ejecutar modo
 * ========================================================= */
async function handleScan() {
	try {
		$("btnScan").disabled = true;

		const video = $("video");
		const canvas = $("canvas");
		const blob = await captureToBlob(video, canvas);

		$("scanResult").innerHTML = `<div class="muted">Procesando…</div>`;

		const { member, mood, confidence } = await recognizeMemberFromBlob(blob);

		ScanMode.lastRecognized = { member, mood, confidence };

		// Ejecutar lógica por modo
		let outcome = null;

		if (ScanMode.mode === "entry") {
			outcome = processEntry(member, mood);
			if (!outcome.ok) throw new Error(outcome.msg);
			showToast(
				"success",
				"Entrada registrada",
				`${member.name} · emoción: ${moodLabel(mood)}`
			);
		}

		if (ScanMode.mode === "move") {
			const roomId = $("roomSelect").value;
			outcome = processMove(member, mood, roomId);
			if (!outcome.ok) throw new Error(outcome.msg);
			const roomName = ROOMS.find((r) => r.id === roomId)?.name || roomId;
			showToast("success", "Acceso permitido", `${member.name} → ${roomName}`);
		}

		if (ScanMode.mode === "exit") {
			outcome = processExit(member, mood);
			if (!outcome.ok) throw new Error(outcome.msg);
			showToast(
				"success",
				"Salida registrada",
				`${member.name} · ánimo: ${moodLabel(outcome.rec.moodEntry)} → ${moodLabel(mood)}`
			);
			renderExitSummary({
				member,
				rec: outcome.rec,
				totalSec: outcome.totalSec,
				guests: outcome.guests,
			});
		}

		// ✅ Estado actualizado tras la acción
		const updatedRec = getInsideRecord(member.personId);

		// ✅ Habilitar invitado según estado ACTUAL
		$("btnAddGuest").disabled = !(updatedRec && updatedRec.inGym);

		// ✅ Render usando updatedRec (no rec antiguo)
		const roomName = updatedRec?.currentRoomId
			? ROOMS.find((r) => r.id === updatedRec.currentRoomId)?.name || updatedRec.currentRoomId
			: "—";

		const guestInfo = (() => {
			const q = canAddGuest(member.personId);
			return `Invitaciones mes: ${q.used}/2 (quedan ${q.left})`;
		})();

		$("scanResult").innerHTML = `
      <div style="font-weight:900">${escapeHTML(member.name)}</div>
      <div class="small muted">
        Emoción detectada: <b>${escapeHTML(moodLabel(mood))}</b> · Confianza: ${(confidence * 100).toFixed(1)}%
      </div>
      <div class="divider"></div>
      <div class="small">Estado: <b>${updatedRec?.inGym ? "Dentro" : "Fuera"}</b></div>
      <div class="small">Sala actual: <b>${escapeHTML(roomName)}</b></div>
      <div class="small muted">${escapeHTML(guestInfo)}</div>
    `;

		renderDashboard();
		renderMembersList();
	} catch (e) {
		const msg = e?.message || "Error desconocido";
		showToast("error", "Error", msg);
		$("scanResult").innerHTML = `<div class="muted">${escapeHTML(msg)}</div>`;
	} finally {
		$("btnScan").disabled = false;
	}
}


/** =========================================================
 * 17) REGISTER: crear socio (Azure + local)
 * ========================================================= */
function randomId() {
	return (
		Math.random().toString(16).slice(2) +
		"-" +
		Math.random().toString(16).slice(2)
	);
}

async function handleRegister() {
	try {
		const name = $("regName").value.trim();
		const note = $("regNote").value.trim();

		if (!name) {
			showToast("error", "Falta nombre", "Introduce nombre y apellidos.");
			return;
		}

		$("btnRegister").disabled = true;

		// Captura
		const v = $("regVideo");
		const c = $("regCanvas");
		const blob = await captureToBlob(v, c);

		// Asegura grupo
		await ensurePersonGroup();

		// Crear person en Azure
		const personId = await createPerson(name, note);

		// Añadir cara
		await addPersonFace(personId, blob);

		// Entrenar
		await trainPersonGroup();

		// Guardar en localStorage
		const members = getMembers();
		members.push({
			localId: randomId(),
			personId,
			name,
			note,
			createdAt: nowISO(),
		});
		setMembers(members);

		pushLog("Registro", `${name} · PersonId guardado local`);
		showToast(
			"success",
			"Registro OK",
			"Socio registrado y entrenado en Azure.",
		);

		$("regName").value = "";
		$("regNote").value = "";
		renderMembersList();
		renderDashboard();
	} catch (e) {
		showToast("error", "Error en registro", e?.message || "Error");
	} finally {
		$("btnRegister").disabled = false;
	}
}

/** =========================================================
 * 18) Settings: init group
 * ========================================================= */
async function handleInitAzure() {
	try {
		const res = await ensurePersonGroup();
		showToast(
			"success",
			"PersonGroup listo",
			res.created ? "Grupo creado." : "Grupo ya existía.",
		);
		$("cfgGroupId").textContent = PERSON_GROUP_ID;
		$("cfgRecModel").textContent = RECOGNITION_MODEL;
	} catch (e) {
		showToast(
			"error",
			"Error",
			e?.message || "No se pudo inicializar el grupo.",
		);
	}
}

/** =========================================================
 * 19) Wiring UI events
 * ========================================================= */
function wireNavAndRouter() {
	showView(currentRoute());
	setActiveNav(currentRoute());
}

function wireScanUI() {
	fillRoomSelect();
	setMode("entry");

	// Mode buttons
	$("modeEntry").addEventListener("click", () => setMode("entry"));
	$("modeMove").addEventListener("click", () => setMode("move"));
	$("modeExit").addEventListener("click", () => setMode("exit"));

	// Camera
	$("btnStartCam").addEventListener("click", async () => {
		try {
			const v = $("video");
			ScanMode.cameraStream = await startCamera(v);
			$("btnStartCam").disabled = true;
			$("btnStopCam").disabled = false;
			$("btnScan").disabled = false;
			showToast("success", "Cámara activa", "Listo para escanear.");
		} catch (e) {
			showToast("error", "Cámara", e?.message || "No se pudo abrir la cámara.");
		}
	});

	$("btnStopCam").addEventListener("click", () => {
		stopCamera($("video"));
		ScanMode.cameraStream = null;
		$("btnStartCam").disabled = false;
		$("btnStopCam").disabled = true;
		$("btnScan").disabled = true;
		$("btnAddGuest").disabled = true;
		showToast("success", "Cámara parada", "—");
	});

	$("btnScan").addEventListener("click", handleScan);
	$("btnAddGuest").addEventListener("click", addGuestForRecognized);
}

function wireRegisterUI() {
	$("btnRegStartCam").addEventListener("click", async () => {
		try {
			await ensurePersonGroup(); // opcional, pero ayuda a fallar pronto si no hay credenciales
			const v = $("regVideo");
			await startCamera(v);
			$("btnRegStartCam").disabled = true;
			$("btnRegStopCam").disabled = false;
			$("btnRegister").disabled = false;
			showToast("success", "Cámara activa", "Listo para registrar.");
		} catch (e) {
			showToast("error", "Cámara/Config", e?.message || "Error al iniciar.");
		}
	});

	$("btnRegStopCam").addEventListener("click", () => {
		stopCamera($("regVideo"));
		$("btnRegStartCam").disabled = false;
		$("btnRegStopCam").disabled = true;
		$("btnRegister").disabled = true;
	});

	$("btnRegister").addEventListener("click", handleRegister);

	$("btnClearLocal").addEventListener("click", () => {
		localStorage.removeItem(LS_KEYS.members);
		localStorage.removeItem(LS_KEYS.state);
		showToast("success", "Borrado", "Datos locales eliminados.");
		renderMembersList();
		renderDashboard();
	});
}

function wireSettingsUI() {
	$("cfgGroupId").textContent = PERSON_GROUP_ID;
	$("cfgRecModel").textContent = RECOGNITION_MODEL;
	$("btnInitAzure").addEventListener("click", handleInitAzure);
}

/** =========================================================
 * 20) Init
 * ========================================================= */
function boot() {
	// Render inicial
	wireNavAndRouter();
	wireScanUI();
	wireRegisterUI();
	wireSettingsUI();

	renderMembersList();
	renderDashboard();

	// "Tiempo real" (simulado)
	setInterval(() => {
		// Solo re-render si estamos en dashboard (ligero)
		if (currentRoute() === "dashboard") renderDashboard();
	}, 1000);
}

document.addEventListener("DOMContentLoaded", boot);
