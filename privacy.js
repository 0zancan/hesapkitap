// Hiding amounts, and locking the app with the phone's own screen lock or fingerprint.
// Runs in <head>, so a locked page is never shown. Both choices belong to this device only.
// The lock covers the screen; it does not encrypt anything.
const Privacy = (() => {
  const HIDE_KEY = "hesapkitap:hide-amounts";
  const LOCK_KEY = "hesapkitap:lock";
  const RELOCK_AFTER = 60000;
  const root = document.documentElement;
  let leftAt = 0;
  let isAsking = false;

  const read = key => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  };
  const isHidden = () => root.dataset.amounts === "hidden";
  const isLocked = () => "locked" in root.dataset;
  const lockId = () => read(LOCK_KEY);
  const randomBytes = () => crypto.getRandomValues(new Uint8Array(32));
  const encode = buffer => btoa(String.fromCharCode(...new Uint8Array(buffer)));
  const decode = text => Uint8Array.from(atob(text), character => character.charCodeAt(0));

  function toggleAmounts() {
    const hide = !isHidden();
    if (hide) root.dataset.amounts = "hidden";
    else delete root.dataset.amounts;
    localStorage.setItem(HIDE_KEY, hide ? "1" : "");
    updateButton();
    render();
  }

  function updateButton() {
    const button = document.getElementById("amountsButton");
    button.title = isHidden() ? "Tutarları göster" : "Tutarları gizle";
    button.setAttribute("aria-label", button.title);
    button.setAttribute("aria-pressed", String(isHidden()));
  }

  function lock() {
    if (!lockId()) return;
    document.querySelector("dialog[open]")?.close();
    root.dataset.locked = "";
  }

  // Resolves when the phone has confirmed its owner.
  function askOwner() {
    return navigator.credentials.get({
      publicKey: {
        challenge: randomBytes(),
        allowCredentials: [{ type: "public-key", id: decode(lockId()), transports: ["internal"] }],
        userVerification: "required",
        timeout: 60000
      }
    });
  }

  async function unlock() {
    if (!isLocked() || isAsking) return;
    isAsking = true;
    const message = document.getElementById("lockMessage");
    message.textContent = "";
    try {
      await askOwner();
      delete root.dataset.locked;
    } catch (error) {
      console.warn("HesapKitap unlock was not completed:", error.name);
      message.textContent = "Kilit açılamadı. Tekrar dene.";
    } finally {
      isAsking = false;
    }
  }

  async function isAvailable() {
    return Boolean(await window.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable?.());
  }

  async function renderLockSetting() {
    const available = await isAvailable();
    const enabled = Boolean(lockId());
    const button = document.getElementById("lockButton");
    button.disabled = !available && !enabled;
    button.textContent = enabled ? "Kilidi kapat" : "Uygulamayı kilitle";
    document.getElementById("lockStatus").textContent = enabled
      ? "Bu cihazda açık. Uygulama açılırken ve bir dakikadan uzun kapalı kalınca sorar."
      : available
        ? "Bu cihazda kapalı. Parmak izin veya telefonunun ekran kilidi kullanılır."
        : "Bu cihazda ekran kilidi ya da parmak izi bulunamadı. Önce telefonunda bir ekran kilidi ayarla.";
  }

  async function toggleLock() {
    try {
      if (lockId()) {
        await askOwner();
        localStorage.removeItem(LOCK_KEY);
        showToast("Uygulama kilidi kapatıldı.");
      } else {
        const credential = await navigator.credentials.create({
          publicKey: {
            challenge: randomBytes(),
            rp: { name: "HesapKitap" },
            user: { id: randomBytes(), name: "HesapKitap kilidi", displayName: "HesapKitap kilidi" },
            pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
            authenticatorSelection: {
              authenticatorAttachment: "platform", userVerification: "required", residentKey: "discouraged"
            },
            timeout: 60000
          }
        });
        localStorage.setItem(LOCK_KEY, encode(credential.rawId));
        showToast("Uygulama kilidi açıldı.");
      }
    } catch (error) {
      console.warn("HesapKitap lock was not changed:", error.name);
      showToast("Kilit ayarı değiştirilmedi.");
    }
    renderLockSetting();
  }

  // The way out when the phone no longer accepts the lock, e.g. after its screen lock was removed.
  async function signOutLocked() {
    if (!confirm("Hesabından çıkış yapılacak ve bu cihazdaki kilit kaldırılacak. Yeniden Google ile giriş yapman gerekecek. Devam edilsin mi?")) return;
    try {
      await auth.signOut();
      localStorage.removeItem(LOCK_KEY);
      delete root.dataset.locked;
      renderLockSetting();
    } catch (error) {
      console.error("HesapKitap locked sign-out error:", error);
      document.getElementById("lockMessage").textContent = "Çıkış yapılamadı. Bağlantını kontrol et.";
    }
  }

  if (read(HIDE_KEY)) root.dataset.amounts = "hidden";
  if (lockId()) root.dataset.locked = "";

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) leftAt = Date.now();
    else if (leftAt && Date.now() - leftAt > RELOCK_AFTER) {
      lock();
      unlock();
    }
  });
  document.addEventListener("DOMContentLoaded", () => {
    updateButton();
    renderLockSetting();
    document.getElementById("amountsButton").addEventListener("click", toggleAmounts);
    document.getElementById("lockButton").addEventListener("click", toggleLock);
    document.getElementById("unlockButton").addEventListener("click", unlock);
    document.getElementById("lockSignOut").addEventListener("click", signOutLocked);
    unlock();
  });

  // An Intl.NumberFormat whose output can be hidden. "plain" always shows the amount.
  function amountFormat(options) {
    const formatter = new Intl.NumberFormat("tr-TR", options);
    return {
      format: value => isHidden() ? "₺•••" : formatter.format(value),
      plain: value => formatter.format(value)
    };
  }

  return { amountFormat, isHidden };
})();
