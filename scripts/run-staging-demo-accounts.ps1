# Asks for the staging Supabase service key (typed hidden), runs the demo account script once,
# then forgets the key. The key is never written to a file or printed.
$secure = Read-Host "Paste the staging Supabase service key (it stays hidden), then press Enter" -AsSecureString
$env:SUPABASE_SERVICE_ROLE_KEY = [System.Net.NetworkCredential]::new('', $secure).Password
try {
  node scripts/staging-demo-accounts.mjs
} finally {
  Remove-Item Env:SUPABASE_SERVICE_ROLE_KEY -ErrorAction SilentlyContinue
}
