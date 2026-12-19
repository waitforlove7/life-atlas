from pathlib import Path

from pydantic_settings import BaseSettings

_API_DIR = Path(__file__).resolve().parents[1]
_REPO_DIR = _API_DIR.parents[1] if len(_API_DIR.parents) >= 2 else _API_DIR


class Settings(BaseSettings):
    database_url: str = "postgresql+asyncpg://atlas:atlas@localhost:5432/lifeatlas"
    app_title: str = "Life Atlas API"
    debug: bool = False
    log_level: str = "INFO"
    cors_origins: str = (
        "http://localhost:3000,http://localhost:3001,"
        "http://127.0.0.1:3000,http://127.0.0.1:3001"
    )
    storage_dir: str | None = None
    max_image_bytes: int = 10 * 1024 * 1024
    max_image_pixels: int = 40_000_000

    model_config = {
        "env_file": (str(_API_DIR / ".env"), str(_REPO_DIR / ".env")),
        "env_file_encoding": "utf-8",
        "extra": "ignore",
    }

    @property
    def cors_origins_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]


settings = Settings()
