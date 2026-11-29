(function (root) {
  function create(databaseName, recordName) {
    const storeName = "credentials";

    function openDatabase() {
      return new Promise((resolve, reject) => {
        const request = root.indexedDB.open(databaseName, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(storeName);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    }

    async function transact(mode, operation) {
      const database = await openDatabase();
      try {
        return await new Promise((resolve, reject) => {
          const transaction = database.transaction(storeName, mode);
          const request = operation(transaction.objectStore(storeName));
          transaction.oncomplete = () => resolve(request.result);
          transaction.onabort = () => reject(transaction.error);
        });
      } finally {
        database.close();
      }
    }

    function record() { return transact("readonly", store => store.get(recordName)); }

    async function summary() {
      const saved = await record();
      return saved ? {id: saved.id, hasUsername: saved.hasUsername} : null;
    }

    async function save(value, metadata = {}) {
      const key = await root.crypto.subtle.generateKey({name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"]);
      const iv = root.crypto.getRandomValues(new Uint8Array(12));
      const plaintext = new TextEncoder().encode(JSON.stringify(value));
      try {
        const ciphertext = await root.crypto.subtle.encrypt({name: "AES-GCM", iv}, key, plaintext);
        const saved = {...metadata, id: root.crypto.randomUUID(), key, iv, ciphertext};
        await transact("readwrite", store => store.put(saved, recordName));
      } finally {
        plaintext.fill(0);
      }
    }

    async function read(id) {
      const saved = await record();
      if (!saved || id !== undefined && saved.id !== id) return null;
      const plaintext = new Uint8Array(await root.crypto.subtle.decrypt({name: "AES-GCM", iv: saved.iv}, saved.key, saved.ciphertext));
      try {
        return JSON.parse(new TextDecoder().decode(plaintext));
      } finally {
        plaintext.fill(0);
      }
    }

    function remove() { return transact("readwrite", store => store.delete(recordName)); }

    return {summary, save, read, remove};
  }

  const piggo = create("netsurf-piggo-credentials", "piggo.me");
  root.NetSurfPiggoCredentials = {...piggo, save: (username, password) => piggo.save({username, password}, {hasUsername: Boolean(username)})};
  root.NetSurfCredentialStore = {create};
})(globalThis);
