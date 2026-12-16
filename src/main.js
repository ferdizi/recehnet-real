import { Fiber, randomSecretKey } from "@nervosnetwork/fiber-js";
import { parseDocument } from "yaml";

const BOTTLE_ADDR =
  "/dns4/bottle.fiber.channel/tcp/443/wss/p2p/QmXen3eUHhywmutEzydCsW4hXBoeVmdET2FJvMX69XJ1Eo";
const BOTTLE_PUBKEY =
  "02b6d4e3ab86a2ca2fad6fae0ecb2e1e559e0b911939872a90abdda6d20302be71";
const role = new URLSearchParams(location.search).get("role") === "customer"
  ? "customer" : "merchant";
const $ = (id) => document.getElementById(id);
$("roleLabel").textContent = role;
document.title = `RecehNet Real — ${role}`;

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  $("log").textContent += line + "\n";
  $("log").scrollTop = $("log").scrollHeight;
  console.log(line);
}

// Persistent testnet identity per role in this browser profile.
// Keys never leave the browser and are never displayed.
function persistedKey(name) {
  const storeKey = `recehnet.real.${role}.${name}`;
  const saved = localStorage.getItem(storeKey);
  if (saved) return Uint8Array.from(saved.match(/../g).map((h) => parseInt(h, 16)));
  const key = randomSecretKey();
  localStorage.setItem(storeKey,
    Array.from(key).map((b) => b.toString(16).padStart(2, "0")).join(""));
  return key;
}

// --- CKB full-address (bech32m) encoding from a lock script ---
const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
function bech32Polymod(values) {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const b = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((b >> i) & 1) chk ^= GEN[i];
  }
  return chk;
}
function hrpExpand(hrp) {
  const out = [];
  for (const c of hrp) out.push(c.charCodeAt(0) >> 5);
  out.push(0);
  for (const c of hrp) out.push(c.charCodeAt(0) & 31);
  return out;
}
function convertBits(data, from, to, pad) {
  let acc = 0, bits = 0;
  const out = [], maxv = (1 << to) - 1;
  for (const v of data) {
    acc = (acc << from) | v; bits += from;
    while (bits >= to) { bits -= to; out.push((acc >> bits) & maxv); }
  }
  if (pad && bits > 0) out.push((acc << (to - bits)) & maxv);
  return out;
}
const hexToBytes = (hex) =>
  Uint8Array.from(hex.replace(/^0x/, "").match(/../g).map((h) => parseInt(h, 16)));

function lockScriptToTestnetAddress(script) {
  const hashType = { data: 0, type: 1, data1: 2, data2: 4 }[script.hash_type];
  const payload = [0x00, ...hexToBytes(script.code_hash), hashType,
    ...hexToBytes(script.args)];
  const data = convertBits(payload, 8, 5, true);
  const polymod = bech32Polymod([...hrpExpand("ckt"), ...data,
    0, 0, 0, 0, 0, 0]) ^ 0x2bc830a3; // bech32m constant
  const checksum = [];
  for (let i = 0; i < 6; i++) checksum.push((polymod >> (5 * (5 - i))) & 31);
  return "ckt1" + [...data, ...checksum].map((d) => BECH32_CHARSET[d]).join("");
}

async function fetchBalanceCkb(script) {
  // CKB testnet indexer: sum capacity of live cells for this lock script.
  const res = await fetch("https://testnet.ckb.dev/indexer", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: 1, jsonrpc: "2.0", method: "get_cells_capacity",
      params: [{ script, script_type: "lock" }],
    }),
  });
  const json = await res.json();
  if (json.error) throw new Error(JSON.stringify(json.error));
  return Number(BigInt(json.result.capacity)) / 1e8;
}

let fiber = null;
let fundingScript = null;
let invoiceHash = null;

async function refresh() {
  const info = await fiber.nodeInfo();
  $("pubkey").textContent = info.pubkey;
  fundingScript = info.default_funding_lock_script;
  $("address").textContent = lockScriptToTestnetAddress(fundingScript);
  const peers = await fiber.listPeers();
  const peerList = peers.peers || peers || [];
  $("peers").textContent = `${peerList.length} connected` +
    (peerList.length ? ` (${peerList.map((p) => p.pubkey?.slice(0, 18) || "?").join(", ")}…)` : "");
  try {
    const chans = await fiber.listChannels({});
    const list = chans.channels || [];
    $("channels").textContent = list.length
      ? list.map((c) => `${c.state?.state_name || c.state || "?"} ${Number(BigInt(c.local_balance || 0)) / 1e8} CKB local`).join("; ")
      : "none";
  } catch (e) { $("channels").textContent = "error: " + e.message; }
  try {
    $("balance").textContent = await fetchBalanceCkb(fundingScript);
  } catch (e) { $("balance").textContent = "unknown (" + e.message + ")"; }
  window.__recehnet = {
    role, pubkey: info.pubkey, address: $("address").textContent,
    peers: peerList.length, balance: $("balance").textContent,
    channels: $("channels").textContent,
  };
  return window.__recehnet;
}

$("start").onclick = async () => {
  try {
    if (!crossOriginIsolated) throw new Error("page is not cross-origin isolated");
    $("start").disabled = true;
    $("status").textContent = "starting…";
    fiber = new Fiber();
    const configDoc = parseDocument(
      fiber.getDefaultConfig("testnet", "https://testnet.ckbapp.dev/"),
      { schema: "failsafe" });
    configDoc.setIn(["fiber", "listening_addr"], "/ip4/127.0.0.1/tcp/0");
    configDoc.setIn(["fiber", "bootnode_addrs"], [BOTTLE_ADDR]);
    configDoc.setIn(["fiber", "announce_listening_addr"], "false");
    await fiber.start(configDoc.toString({ lineWidth: 0 }),
      persistedKey("fiberKey"), persistedKey("ckbKey"),
      undefined, "info", `testnet:recehnet-${role}`);
    $("status").textContent = "running";
    log(`node started role=${role}`);
    for (const id of ["connect", "refresh", "openChannel", "invoice", "pay"])
      $(id).disabled = false;
    log(JSON.stringify(await refresh()));
  } catch (e) {
    $("status").textContent = "error";
    log("start failed: " + (e.stack || e.message));
    $("start").disabled = false;
  }
};

$("connect").onclick = async () => {
  try {
    log("connecting to bottle…");
    await fiber.connectPeer({ address: BOTTLE_ADDR, save: true });
    // WSS handshake is async; poll listPeers until bottle shows up.
    for (let i = 0; i < 30; i++) {
      const state = await refresh();
      if (state.peers > 0) { log("bottle peer connected"); return; }
      await new Promise((r) => setTimeout(r, 2000));
    }
    log("connectPeer returned but no peer after 60s");
  } catch (e) { log("connect failed: " + (e.stack || e.message)); }
};

$("refresh").onclick = async () => {
  try { log(JSON.stringify(await refresh())); }
  catch (e) { log("refresh failed: " + e.message); }
};

// Manual, reviewed step only. Locks 500 testnet CKB in a funding tx.
$("openChannel").onclick = async () => {
  try {
    log("opening 500 CKB channel to bottle…");
    const res = await fiber.openChannel({
      pubkey: BOTTLE_PUBKEY,
      funding_amount: "0xba43b7400", // 500 CKB in shannons
      public: true,
    });
    log("openChannel: " + JSON.stringify(res));
    await refresh();
  } catch (e) { log("openChannel failed: " + (e.stack || e.message)); }
};

$("invoice").onclick = async () => {
  try {
    const ckb = Number($("amount").value);
    const preimage = crypto.getRandomValues(new Uint8Array(32));
    const inv = await fiber.newInvoice({
      amount: "0x" + BigInt(Math.round(ckb * 1e8)).toString(16),
      currency: "Fibt",
      description: `RecehNet WiFi (${role})`,
      payment_preimage: "0x" + Array.from(preimage)
        .map((b) => b.toString(16).padStart(2, "0")).join(""),
    });
    $("invoiceOut").textContent = inv.invoice_address;
    const parsed = await fiber.parseInvoice({ invoice: inv.invoice_address });
    invoiceHash = parsed.payment_hash || parsed.data?.payment_hash;
    $("invoiceStatus").textContent = "created, waiting for payment";
    log("invoice created: " + inv.invoice_address);
    const poll = setInterval(async () => {
      try {
        const state = await fiber.getInvoice({ payment_hash: invoiceHash });
        $("invoiceStatus").textContent = state.status;
        if (state.status === "Paid" || state.status === "Cancelled" ||
            state.status === "Expired") clearInterval(poll);
      } catch (e) { log("getInvoice: " + e.message); clearInterval(poll); }
    }, 2000);
  } catch (e) { log("invoice failed: " + (e.stack || e.message)); }
};

$("pay").onclick = async () => {
  try {
    $("payStatus").textContent = "sending…";
    const res = await fiber.sendPayment({ invoice: $("payInput").value.trim() });
    $("payStatus").textContent = res.status || JSON.stringify(res);
    log("sendPayment: " + JSON.stringify(res));
    await refresh();
  } catch (e) {
    $("payStatus").textContent = "failed";
    log("pay failed: " + (e.stack || e.message));
  }
};

log(`ready role=${role} crossOriginIsolated=${crossOriginIsolated}`);
