# Exact files the isolated run may use. SHA-256 values were checked against the publishers' published values (see docs/VOICE.md);
# config.json and tokenizer.json are not LFS files, so their hashes are recorded from the downloaded copies.
@{
  Exe = @{ Path = 'bin\ptts.exe'; Sha256 = 'b7cb40953fa0d5833e8263d2aa15a8d5915bba1249b8f2a6e679dbf38d561fc9'; Source = 'ptts-0.8.1-x86_64-pc-windows-msvc.zip, release asset sha256 a579f68532ddc6f563d04e51d4e4051848bd80ecd87c51928a69cdf1e6bef35b' }
  Files = @(
    @{ Path = 'model\model.q8.gguf';             Sha256 = 'a7d9aad2cd6dc66473f24a08bc6d2939030ef4d751ef82349361fbef3272dbae' }
    @{ Path = 'model\config.json';               Sha256 = 'b5d0f88353638370d94035b7d73d7d6577c0554d78f8d7ecfd40490aae39ae85' }
    @{ Path = 'model\tokenizer.json';            Sha256 = '691a00068fa7b989f2f3e5ae5daa2d1a5bb319f2d5360deafcfb19a8bb6e7936' }
    @{ Path = 'model\tokenizer.model';           Sha256 = '82e4572006d64d483317074c22c368e87779640b6f3a9dcd07b7caae32b030ce' }
    @{ Path = 'model\default-voice.safetensors'; Sha256 = 'dc537478eaadc1a5257fcda2e3501ab81e14c111a5d95a5838f350db2afd0f1a' }
    @{ Path = 'voices\40QrMVgAxFiUnP9f.safetensors'; Sha256 = '0de1098d1051686a138d068e83ff09deb5053328bc74ec9541a1fdb90bfc24da' }  # Micah
    @{ Path = 'voices\JOW0vchyswkQUMDS.safetensors'; Sha256 = 'cc9ac1107b0ffce282374a19beb7bfa95847724e6b7afbac991b4ae4277d5e6d' }  # Spencer
    @{ Path = 'voices\0zLApsZfVLLNaEGl.safetensors'; Sha256 = 'dc1341c8937af5534e6bbcc5c0fc5e7c10312229b59061228074f93683fe2261' }  # Trevor
    @{ Path = 'voices\bXwrkHhURL1VFJdG.safetensors'; Sha256 = 'a879938aa9a2df0a8220bdadef88137929f71e887bd91e7db205bd5fa11661d2' }  # Hadley
    @{ Path = 'voices\gfP44RlHwr2kEwk7.safetensors'; Sha256 = 'bcc207a73b7885e45b49ab633d3377a10158292e3a7cef9cd6764ad107f1cb9b' }  # Bryony
    @{ Path = 'voices\m9MxpY6IUGXtWp76.safetensors'; Sha256 = 'a906ebf17e43fded12b3d6bd077abb2df33bc86eff51c1beeb82e5d416527db3' }  # Lottie
    @{ Path = 'voices\qIxlZ7Ei8KvWlyQH.safetensors'; Sha256 = '6e04b84d3ae8751b22bca0a4f63936f9cb648f4f2182b2d0788071ea1c0b68a1' }  # Preston
    @{ Path = 'voices\zUCxzrOrugTSis03.safetensors'; Sha256 = 'ff1d0735b8b45710462b1d1f846da040f970c6eb62c7c2f36dbfb8e5bde74f1e' }  # Edwin
  )
  # Character to voice file (the casting in src/lib/mission/voice/casting.ts).
  Voices = @{
    ozo = 'voices\40QrMVgAxFiUnP9f.safetensors'; claude = 'voices\JOW0vchyswkQUMDS.safetensors'; chatgpt = 'voices\0zLApsZfVLLNaEGl.safetensors'
    gemini = 'voices\gfP44RlHwr2kEwk7.safetensors'; qwen = 'voices\bXwrkHhURL1VFJdG.safetensors'; meta = 'voices\m9MxpY6IUGXtWp76.safetensors'
    grok = 'voices\qIxlZ7Ei8KvWlyQH.safetensors'; sys = 'voices\zUCxzrOrugTSis03.safetensors'
  }
}
