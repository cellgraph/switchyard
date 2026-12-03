#!/usr/bin/env bash
# Runs on the agent VM in a Rex block, as an agent would, with the agent's GitHub access.
# Usage: smoke-agent.sh open REPO BRANCH RESULT_FILE | close REPO PR_NUMBER BRANCH
set -euo pipefail
case $1 in
  open)
    repo=$2 branch=$3 result=$4
    work=$(mktemp -d)
    git clone -q "https://github.com/$repo.git" "$work"
    cd "$work"
    git switch -q -c "$branch"
    date -u >smoke.txt
    git add smoke.txt
    git commit -q -m "test: Switchyard smoke $branch"
    git push -q -u origin "$branch"
    url=$(gh pr create -R "$repo" --base main --head "$branch" --title "Smoke $branch" \
      --body "Opened by the Switchyard smoke test. It closes this PR when it finishes.")
    number=${url##*/}
    gh pr review "$number" -R "$repo" --comment --body "Smoke test review."
    gh api "repos/$repo/commits/$(git rev-parse HEAD)/check-runs" --jq .total_count >/dev/null
    if git push -q origin HEAD:main 2>/dev/null; then
      echo "An agent could update main in $repo" >&2
      exit 1
    fi
    echo "$number $(git rev-parse HEAD)" >"$result"
    ;;
  close)
    gh pr close "$3" -R "$2"
    # Not `gh pr close --delete-branch`: it encodes the branch's slashes, which the
    # credential-adding proxy rejects.
    gh api -X DELETE "repos/$2/git/refs/heads/$4"
    ;;
  *) exit 2 ;;
esac
