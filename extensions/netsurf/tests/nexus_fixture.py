"""NexusPHP engine fixtures, independent of PigGo's current SPA theme.

Older generic lifecycle tests use the default site ID with PHP fixture pages.
Configure only their temporary extension copies; current PigGo calendar/login
tests continue to run the unmodified production adapter.
"""

from pathlib import Path


def configure_nexus_fixture(extension: Path) -> None:
    if extension.resolve() == Path(__file__).resolve().parents[1]:
        raise ValueError("A Nexus fixture must not modify the installed source")
    with (extension / "catalog.js").open("a", encoding="utf-8") as source:
        source.write("\nObject.assign(NetSurfCatalog.find(site=>site.id==='piggo'),{homePath:'/index.php',signinPath:'/attendance.php'});\n")
    with (extension / "site-rules.js").open("a", encoding="utf-8") as source:
        source.write("\nObject.assign(NetSurfRules.get('https://piggo.me'),{renderedCalendar:false,continueAttendanceForm:false,browserLogin:false});\n")
