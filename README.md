# bot-stiker

Bot WhatsApp stiker & audio (Baileys).

## Menjalankan

```bash
npm install
npm start
```

## Pairing WhatsApp

Terminal akan meminta pairing saat belum ada sesi di folder `auth/` atau saat sesi keluar. Tersedia 2 opsi:

1. **Kode Pairing (8 digit)** — masukkan nomor WhatsApp dengan format `628XXXXX`. Kode 8 digit ditampilkan di terminal dengan countdown berlaku 1 menit. Jika kedaluwarsa, kode baru dibuat otomatis.
2. **QR Code** — QR disimpan sebagai `pairing.png` di folder utama proyek (bukan subfolder). File `pairing.png` dihapus otomatis setelah berhasil terhubung ke WhatsApp.

Untuk memaksa pairing ulang (menghapus sesi lama di `auth/`):

```bash
npm run pair
```

Atau hapus folder `auth/` lalu jalankan `npm start`.
