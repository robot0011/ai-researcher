from pathlib import Path
from sqlalchemy import inspect, text
from sqlmodel import SQLModel, Session, create_engine, select
from app.config import settings

db_url = settings.DATABASE_URL
if db_url.startswith("sqlite"):
    Path("./data").mkdir(parents=True, exist_ok=True)
    connect_args = {"check_same_thread": False}
else:
    connect_args = {}

engine = create_engine(db_url, echo=False, connect_args=connect_args)


def init_db():
    from app.models.sql_models import Library

    SQLModel.metadata.create_all(engine)

    insp = inspect(engine)
    if "paper" in insp.get_table_names():
        cols = [c["name"] for c in insp.get_columns("paper")]
        if "library_uid" not in cols:
            with engine.begin() as conn:
                conn.execute(text("ALTER TABLE paper ADD COLUMN library_uid VARCHAR DEFAULT 'lib_default'"))
                conn.execute(text("UPDATE paper SET library_uid = 'lib_default' WHERE library_uid IS NULL"))

    with Session(engine) as session:
        default_lib = session.exec(select(Library).where(Library.library_uid == "lib_default")).first()
        if not default_lib:
            session.add(
                Library(
                    library_uid="lib_default",
                    name="General Library",
                    description="Default research paper collection",
                )
            )
            session.commit()


def get_session():
    with Session(engine) as session:
        yield session
