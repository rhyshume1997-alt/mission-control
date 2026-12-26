"""Names and limits for the Bright smart meter reader."""

from datetime import timedelta

DOMAIN = "bright_meter"
API = "https://api.glowmarkt.com/api/v0-1"
# The Bright app's own public application id, the same for everyone. It is not a secret.
APPLICATION_ID = "b0f1b774-a586-4f72-9edd-27ead8aa7a8d"

UPDATE_EVERY = timedelta(hours=1)
FIRST_IMPORT_DAYS = 90
RECHECK_DAYS = 10  # late readings are picked up for this long
MAX_DAYS_PER_REQUEST = 10

# Bright's name for a reading -> (our key, shown name, unit)
SERIES = {
    "electricity.consumption": ("electricity_usage", "Electricity usage", "kWh"),
    "electricity.consumption.cost": ("electricity_cost", "Electricity cost", "GBP"),
    "gas.consumption": ("gas_usage", "Gas usage", "kWh"),
    "gas.consumption.cost": ("gas_cost", "Gas cost", "GBP"),
}
