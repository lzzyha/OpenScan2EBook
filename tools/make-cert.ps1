# 重新生成自签证书。换 IP、换机器时跑一次。
#   powershell -ExecutionPolicy Bypass -File tools\make-cert.ps1              # 自动探测本机局域网 IP
#   powershell -ExecutionPolicy Bypass -File tools\make-cert.ps1 -Ip 10.0.0.5 # 指定 IP
param(
    [string]$Ip = "",
    [string]$Cn = "OpenScan2EBook Local",
    [int]$Days = 825
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$certDir = Join-Path $root ".certs"
New-Item -ItemType Directory -Force -Path $certDir | Out-Null

$openssl = $null
foreach ($candidate in @(
        "C:\Program Files\Git\usr\bin\openssl.exe",
        "C:\Program Files (x86)\Git\usr\bin\openssl.exe",
        (Join-Path $root "_tools\PortableGit\usr\bin\openssl.exe")
    )) {
    if (Test-Path $candidate) { $openssl = $candidate; break }
}
if (-not $openssl) {
    $cmd = Get-Command openssl -ErrorAction SilentlyContinue
    if ($cmd) { $openssl = $cmd.Source }
}
if (-not $openssl) {
    throw "找不到 openssl。装 Git for Windows，或把 PortableGit 放到 _tools\PortableGit 下。"
}

if (-not $Ip) {
    try {
        $Ip = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop |
            Where-Object { $_.IPAddress -notlike "127.*" -and $_.IPAddress -notlike "169.254.*" } |
            Select-Object -First 1 -ExpandProperty IPAddress
    } catch { $Ip = "" }
}
$ipLine = if ($Ip) { "IP.2 = $Ip" } else { "" }

$cnf = @"
[req]
distinguished_name = dn
x509_extensions = v3
prompt = no

[dn]
CN = $Cn

[v3]
basicConstraints = critical,CA:TRUE
keyUsage = critical,digitalSignature,keyEncipherment,keyCertSign
extendedKeyUsage = serverAuth
subjectAltName = @alt

[alt]
DNS.1 = localhost
DNS.2 = openscan2ebook.local
IP.1 = 127.0.0.1
$ipLine
"@

$cnfPath = Join-Path $certDir "openssl.cnf"
Set-Content -Path $cnfPath -Value $cnf -Encoding utf8NoBOM

& $openssl req -x509 -newkey rsa:2048 -nodes `
    -days $Days `
    -keyout (Join-Path $certDir "dev-key.pem") `
    -out (Join-Path $certDir "dev-cert.pem") `
    -config $cnfPath 2>$null

& $openssl x509 -in (Join-Path $certDir "dev-cert.pem") `
    -outform DER -out (Join-Path $certDir "ca.crt")

Write-Host "证书已生成：$certDir"
Write-Host "  SAN: localhost, 127.0.0.1$(if ($Ip) { ", $Ip" } else { "" })"
Write-Host "有效期 $Days 天。重启服务生效，手机需要重新安装 ca.crt。"