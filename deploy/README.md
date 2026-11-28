# Lenovo deployment files

Follow the [equipment installation guide](../docs/INSTALL.md). The base Compose
file uses loopback, a persistent volume, and a non-root image. The bootstrap
overlay supplies a protected password file for the first healthy start.
The collectors run on their own hosts through the provided installers.
