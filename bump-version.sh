#!/bin/sh
# Give this publish a new version stamp, so phones fetch fresh files and
# open apps reload themselves (see checkForUpdate in app.js). Run before pushing.
v=$(date +%Y%m%d%H%M%S)
sed -i '' -E "s/data-version=\"[0-9]+\"/data-version=\"$v\"/; s/\?v=[0-9]+/?v=$v/g" index.html
echo "version $v"
