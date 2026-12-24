"""A disk that never answers, for one folder (``FIRE_HANGING_FOLDER``): listing it or any folder in it, or reading a database
there, takes forever, as on a network disk that went away. (The app's own stand-in opens its database to write: it goes on.) Python loads this by itself in a process whose ``PYTHONPATH`` names this folder."""
import os
import sqlite3
import time

FOLDER = os.environ.get("FIRE_HANGING_FOLDER")


def hanging(list_it):
    def listed(path=".", *args):
        if isinstance(path, (str, os.PathLike)) and os.path.realpath(path).startswith(FOLDER):
            time.sleep(3600)
        return list_it(path, *args)
    return listed


def opened(database, *args, **kwargs):
    if "mode=ro" in str(database) and FOLDER in os.path.realpath(str(database).removeprefix("file://").partition("?")[0]):
        time.sleep(3600)
    return connect(database, *args, **kwargs)


connect = sqlite3.connect
if FOLDER:
    FOLDER = os.path.realpath(FOLDER)
    os.scandir, os.listdir = hanging(os.scandir), hanging(os.listdir)
    sqlite3.connect = opened
