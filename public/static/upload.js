// Upload direct navigateur -> Vercel Blob (le fichier ne passe pas par la fonction Flask,
// donc pas de limite de 4,5 Mo). Même requête que @vercel/blob/client `upload()`,
// sans dépendance externe :
//   1. Flask délivre un jeton client limité à ce chemin et à cette taille ;
//   2. le navigateur calcule le SHA-256 puis envoie le fichier à Blob ;
//   3. Flask enregistre le fichier (URL + checksum) dans la base.
const BLOB_API = "https://vercel.com/api/blob";
const csrf = () => document.querySelector('meta[name="csrf-token"]').content;

export function safeName(name) {
  const base = name.split(/[\\/]/).pop().trim().replace(/[^A-Za-z0-9._-]+/g, "_");
  return base.replace(/^[._]+|[._]+$/g, "").slice(0, 120);
}

async function sha256Hex(file) {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function postJson(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "X-CSRF-Token": csrf() },
    body: JSON.stringify(body),
    credentials: "same-origin",
  });
  if (!res.ok) {
    let detail = "";
    try { detail = (await res.json()).error || ""; } catch { /* réponse non JSON */ }
    throw new Error(detail || t("HTTP {status} sur {url}", { status: res.status, url }));
  }
  return res.json();
}

function putBlob(pathname, file, clientToken, onProgress) {
  const storeId = clientToken.split("_")[3];
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", `${BLOB_API}/?${new URLSearchParams({ pathname })}`);
    xhr.setRequestHeader("authorization", `Bearer ${clientToken}`);
    xhr.setRequestHeader("x-api-version", "13");
    xhr.setRequestHeader("x-vercel-blob-access", "public");
    xhr.setRequestHeader("x-vercel-blob-store-id", storeId);
    xhr.setRequestHeader("x-content-type", file.type || "application/octet-stream");
    xhr.setRequestHeader("x-content-length", String(file.size));
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve(JSON.parse(xhr.responseText));
      else reject(new Error(`${t("Blob a refusé l'envoi")} (HTTP ${xhr.status}) ${xhr.responseText.slice(0, 200)}`));
    };
    xhr.onerror = () => reject(new Error(t("erreur réseau pendant l'envoi")));
    xhr.send(file);
  });
}

export async function uploadToBlob({ file, folder, fileName, tokenUrl, registerUrl, extra = {}, onStatus = () => {} }) {
  const name = fileName || safeName(file.name);
  const pathname = `${folder}/${name}`;
  onStatus(t("calcul du checksum…"));
  const sha256 = await sha256Hex(file);
  onStatus(t("autorisation…"));
  const { clientToken } = await postJson(tokenUrl, {
    type: "blob.generate-client-token",
    payload: { pathname, clientPayload: null, multipart: false },
  });
  const result = await putBlob(pathname, file, clientToken, (p) => onStatus(t("envoi {p} %", { p })));
  onStatus(t("enregistrement…"));
  const reg = await postJson(registerUrl, {
    ...extra, name, sha256, size: file.size, url: result.url, pathname: result.pathname,
  });
  if (!reg.ok) throw new Error(reg.error || t("enregistrement refusé"));
  onStatus(t("terminé ✔"));
  return reg;
}
