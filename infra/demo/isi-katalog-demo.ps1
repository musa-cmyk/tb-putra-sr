# TB Putra SR - isi merek dan barang contoh di katalog publik demo.
# Hanya untuk DEMO. Tidak menghapus data. Boleh dijalankan ulang bila terhenti.
# Jalankan setelah PR katalog merek di-merge dan demo online selesai diperbarui.
param(
  [string]$EnvFile = "$HOME\TBPSR-DEMO-RAHASIA\render-demo-lengkap.env",
  [string]$Alamat = 'tbpsr-demo.vercel.app'
)

function Berhenti($pesan) { Write-Host ""; Write-Host "BERHENTI: $pesan" -ForegroundColor Red; exit 1 }
function Langkah($pesan) { Write-Host ""; Write-Host "== $pesan" -ForegroundColor Cyan }

Langkah "1/2 Memeriksa Docker dan file rahasia"
docker version --format '{{.Server.Version}}' | Out-Null
if ($LASTEXITCODE -ne 0) { Berhenti "Docker belum jalan. Buka Docker Desktop, tunggu sampai hijau, lalu ulangi." }
if (-not (docker images -q tbpsr-demo)) { Berhenti "Wadah tbpsr-demo tidak ditemukan di laptop ini. Kirim foto layar ini." }
if (-not (Test-Path $EnvFile)) { Berhenti "File rahasia tidak ditemukan di $EnvFile" }
foreach ($nama in 'BOOTSTRAP_ADMIN_PASSWORD', 'DEMO_ACCOUNT_PASSWORD') {
  if (-not (Select-String -Path $EnvFile -Pattern "^$nama=.+" -Quiet)) { Berhenti "$nama belum ada di file rahasia. Kirim foto layar ini." }
}
$skrip = $PSScriptRoot
if (Test-Path "$PSScriptRoot/seed/isi-katalog.mjs") { $skrip = "$PSScriptRoot/seed" }
if (-not (Test-Path "$skrip/isi-katalog.mjs")) { Berhenti "File isi-katalog.mjs tidak ada di folder skrip ini." }
Write-Host "Siap. Alamat demo: $Alamat"

Langkah "2/2 Mengisi katalog (sekitar 5-10 menit, jangan ditutup)"
docker run --rm --env-file "$EnvFile" -e APP_ENV=staging -e "DEMO_HOSTNAME=$Alamat" -e "DEMO_API_BASE=https://$Alamat" -v "${skrip}:/isi:ro" --entrypoint node tbpsr-demo /isi/isi-katalog.mjs
if ($LASTEXITCODE -ne 0) { Berhenti "Pengisian belum selesai. Kirim foto layar ini; perintah yang sama aman diulang." }

Write-Host ""
Write-Host "SELESAI. Buka https://tbpsr-katalog.vercel.app" -ForegroundColor Green
