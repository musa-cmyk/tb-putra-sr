# Jalankan hanya di komputer sendiri. Token diminta tersembunyi, bukan argumen command.
$ErrorActionPreference = 'Stop'
$factorySecureToken = $null
$factoryTokenPointer = [IntPtr]::Zero
$factoryBotToken = $null
try {
    $factorySecureToken = Read-Host 'Tempel token BotFather di sini (tidak terlihat), lalu Enter' -AsSecureString
    $factoryTokenPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($factorySecureToken)
    $factoryBotToken = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($factoryTokenPointer)
    if ($factoryBotToken -notmatch '^\d{5,}:[A-Za-z0-9_-]{20,}$') { throw 'Invalid token' }
    $factoryApiBase = 'https://api.telegram.org/bot' + $factoryBotToken + '/'
    $factoryWebhook = Invoke-RestMethod -Method Post -Uri ($factoryApiBase + 'getWebhookInfo') -TimeoutSec 15
    if (-not $factoryWebhook.ok -or $factoryWebhook.result.url) {
        Write-Host 'Bot ini sudah memiliki webhook atau tidak dapat diperiksa. Gunakan bot baru untuk setup; helper tidak menghapus webhook.'
        return
    }
    $factoryMe = Invoke-RestMethod -Method Post -Uri ($factoryApiBase + 'getMe') -TimeoutSec 15
    if (-not $factoryMe.ok) { throw 'Cannot identify bot' }
    $factoryMarker = 'FACTORY_SETUP_' + [Guid]::NewGuid().ToString('N')
    Write-Host ('Buka Telegram, cari bot Anda: @' + $factoryMe.result.username)
    Write-Host 'Tekan Start, lalu kirim teks berikut di CHAT PRIBADI dengan bot:'
    Write-Host $factoryMarker
    $factoryMatches = @()
    for ($factoryAttempt = 1; $factoryAttempt -le 3; $factoryAttempt++) {
        $null = Read-Host 'Setelah pesan dikirim, tekan Enter untuk memeriksa'
        $factoryUpdates = Invoke-RestMethod -Method Post -Uri ($factoryApiBase + 'getUpdates') -Body @{timeout=0;limit=100;allowed_updates='["message"]'} -TimeoutSec 15
        if (-not $factoryUpdates.ok) { throw 'Cannot read updates' }
        $factoryMatches = @($factoryUpdates.result | Where-Object {
            $_.message.chat.type -eq 'private' -and
            $_.message.text -eq $factoryMarker -and
            -not $_.message.from.is_bot -and
            $_.message.chat.id -eq $_.message.from.id
        })
        if ($factoryMatches.Count -gt 0) { break }
    }
    if ($factoryMatches.Count -ne 1) {
        Write-Host 'Belum ditemukan tepat satu pesan setup. Pastikan chat pribadi yang benar dan coba jalankan helper lagi.'
        return
    }
    Write-Host ''
    Write-Host ('TELEGRAM_CHAT_ID = ' + $factoryMatches[0].message.chat.id)
    Write-Host ('Telegram user ID Anda = ' + $factoryMatches[0].message.from.id)
    Write-Host 'Salin CHAT_ID ke GitHub Secrets. Token tidak ditulis ke berkas atau output.'
    Write-Host 'Jangan kirim token, hasil getUpdates, atau screenshot token melalui chat.'
} catch {
    Write-Host 'Setup gagal. Periksa token, koneksi dan pesan Start. Detail error disembunyikan agar token tidak bocor.'
} finally {
    $factoryBotToken = $null
    $factoryApiBase = $null
    if ($factoryTokenPointer -ne [IntPtr]::Zero) {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($factoryTokenPointer)
    }
    if ($null -ne $factorySecureToken) { $factorySecureToken.Dispose() }
}

