param([string]$OutputPath = (Join-Path $PSScriptRoot 'DesktopWorker.exe'))
$ErrorActionPreference = 'Stop'
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$wpf = Join-Path (Split-Path $csc) 'WPF'
& $csc /nologo /target:exe /optimize+ /out:"$OutputPath" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll /r:"$wpf\UIAutomationClient.dll" /r:"$wpf\UIAutomationTypes.dll" /r:"$wpf\WindowsBase.dll" (Join-Path $PSScriptRoot 'DesktopWorker.cs')
if ($LASTEXITCODE -ne 0) { throw 'native desktop worker compile failed' }
