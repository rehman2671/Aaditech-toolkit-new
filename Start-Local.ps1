Set-Location $PSScriptRoot
docker start aaditech-local-mysql
if ($LASTEXITCODE -ne 0) { throw 'Start Docker Desktop first, then retry.' }
npm start
