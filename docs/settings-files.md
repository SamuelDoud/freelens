# Settings files

Freelens keeps its settings, favorites, hotbars and the state of installed
extensions in JSON files in its user data directory.

## A file that cannot be read

When a settings file cannot be used, Freelens does not stop and does not
overwrite it. A file is unusable when it is empty, cut off, not valid JSON,
valid JSON that is not an object (`[]`, `"text"`), unreadable (permissions),
or a directory.

Freelens moves it to `<name>.broken-<YYYY-MM-DDTHH-MM-SS-mmmZ>` next to the original,
starts with the defaults for that store, and shows one message after start
naming each file and where it went. To get the old settings back, quit
Freelens, fix the backup and move it back to its original name.

When the file cannot be moved aside either (the directory is not writable),
Freelens shows an error naming the file and exits.

The stores of extensions are not set aside: an extension's store fails to load
on such a file, unless the extension asks `conf` to clear it.

## Other start-up errors

Any other error that stops Freelens from starting is shown in an error box
before the process exits, as well as written to the terminal.
